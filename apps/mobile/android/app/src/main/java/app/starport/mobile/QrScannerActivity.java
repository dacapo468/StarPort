package app.starport.mobile;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.graphics.SurfaceTexture;
import android.hardware.display.DisplayManager;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Size;
import android.view.Display;
import android.view.Surface;
import android.view.TextureView;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import com.google.zxing.BarcodeFormat;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.MultiFormatReader;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.common.HybridBinarizer;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.Collections;
import java.util.EnumMap;
import java.util.Map;

public final class QrScannerActivity extends Activity {
    private static final int CAMERA_PERMISSION=51, PICK_IMAGE=52;
    private HandlerThread thread;
    private Handler work;
    private TextureView preview;
    private Size previewSize;
    private int sensorOrientation;
    private TextView instructions;
    private CameraDevice camera;
    private CameraCaptureSession session;
    private ImageReader frames;
    private Surface surface;
    private boolean opening;
    private int epoch;
    private volatile boolean resumed,finished;
    private final MultiFormatReader decoder=new MultiFormatReader();
    private final DisplayManager.DisplayListener displayListener=new DisplayManager.DisplayListener() {
        @Override public void onDisplayAdded(int id) {}
        @Override public void onDisplayRemoved(int id) {}
        @Override public void onDisplayChanged(int id) {
            Display display=preview.getDisplay();
            if (display!=null && display.getDisplayId()==id) updatePreviewTransform();
        }
    };

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        Map<DecodeHintType,Object> hints=new EnumMap<>(DecodeHintType.class);
        hints.put(DecodeHintType.POSSIBLE_FORMATS,Collections.singletonList(BarcodeFormat.QR_CODE));
        hints.put(DecodeHintType.TRY_HARDER,Boolean.TRUE);
        decoder.setHints(hints);
        thread=new HandlerThread("Starport QR");
        thread.start();
        work=new Handler(thread.getLooper());

        LinearLayout stack=new LinearLayout(this);
        stack.setOrientation(LinearLayout.VERTICAL);
        stack.setBackgroundColor(0xff0a1321);
        int inset=Math.round(16*getResources().getDisplayMetrics().density);
        stack.setPadding(inset,inset,inset,inset);
        instructions=new TextView(this);
        instructions.setText(UrlPolicy.text("Point your camera at the Starport pairing QR code","对准电脑上的星港配对二维码"));
        instructions.setTextColor(0xffe5eff9);
        instructions.setTextSize(18);
        stack.addView(instructions);
        preview=new TextureView(this);
        stack.addView(preview,new LinearLayout.LayoutParams(-1,0,1));
        Button gallery=new Button(this);
        gallery.setText(UrlPolicy.text("Choose QR image from photos","从相册选二维码图片"));
        gallery.setOnClickListener(view->{
            Intent intent=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("image/*");
            try { startActivityForResult(intent,PICK_IMAGE); }
            catch (android.content.ActivityNotFoundException ignored) { note(UrlPolicy.text("No image picker available","没有可用的图片选择器")); }
        });
        stack.addView(gallery);
        Button manual=new Button(this);
        manual.setText(UrlPolicy.text("Enter manually","手动输入"));
        manual.setOnClickListener(view->{ setResult(RESULT_OK,new Intent().putExtra("manual",true)); finish(); });
        stack.addView(manual);
        setContentView(stack);

        preview.setSurfaceTextureListener(new TextureView.SurfaceTextureListener() {
            @Override public void onSurfaceTextureAvailable(SurfaceTexture texture,int width,int height) { startIfReady(); }
            @Override public void onSurfaceTextureSizeChanged(SurfaceTexture texture,int width,int height) {
                updatePreviewTransform();
            }
            @Override public boolean onSurfaceTextureDestroyed(SurfaceTexture texture) { work.post(()->closeCamera()); return true; }
            @Override public void onSurfaceTextureUpdated(SurfaceTexture texture) {}
        });
        if (!getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) {
            note(UrlPolicy.text("No camera found. Choose a QR code image from your photos or enter manually.","没有相机。可以从相册选择二维码图片或手动输入。"));
        } else if (checkSelfPermission(Manifest.permission.CAMERA)!=PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.CAMERA},CAMERA_PERMISSION);
        }
    }

    @Override protected void onResume() {
        super.onResume();
        resumed=true;
        getSystemService(DisplayManager.class).registerDisplayListener(displayListener,null);
        startIfReady();
    }
    @Override protected void onPause() {
        resumed=false;
        getSystemService(DisplayManager.class).unregisterDisplayListener(displayListener);
        work.post(this::closeCamera);
        super.onPause();
    }
    @Override protected void onDestroy() { work.post(()->closeCamera()); thread.quitSafely(); super.onDestroy(); }
    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] results) {
        super.onRequestPermissionsResult(code,permissions,results);
        if (code!=CAMERA_PERMISSION) return;
        if (results.length>0 && results[0]==PackageManager.PERMISSION_GRANTED) startIfReady();
        else note(UrlPolicy.text("Camera access denied. Choose a QR code image from your photos or enter manually.","相机未获授权。可以从相册选择二维码图片或手动输入。"));
    }

    private void startIfReady() {
        if (!resumed || !preview.isAvailable() || checkSelfPermission(Manifest.permission.CAMERA)!=PackageManager.PERMISSION_GRANTED) return;
        SurfaceTexture texture=preview.getSurfaceTexture();
        if (texture!=null) work.post(()->openCamera(texture));
    }

    private static Size selectSize(Size[] sizes) {
        if (sizes==null || sizes.length==0) throw new IllegalArgumentException("Camera has no output size");
        return Arrays.stream(sizes).min((a,b)->Long.compare(score(a),score(b))).get();
    }

    private static long score(Size size) {
        return Math.abs((long)size.getWidth()*size.getHeight()-921600L);
    }

    private void updatePreviewTransform() {
        Display display=preview.getDisplay();
        int width=preview.getWidth(), height=preview.getHeight();
        if (previewSize==null || display==null || width==0 || height==0) return;

        // TextureView already rotates the buffer by the sensor orientation and stretches it to the view.
        boolean sensorSwapsAxes=sensorOrientation%180!=0;
        int naturalWidth=sensorSwapsAxes?previewSize.getHeight():previewSize.getWidth();
        int naturalHeight=sensorSwapsAxes?previewSize.getWidth():previewSize.getHeight();
        int rotation=display.getRotation();
        boolean displaySwapsAxes=rotation==Surface.ROTATION_90 || rotation==Surface.ROTATION_270;
        int rotatedWidth=displaySwapsAxes?naturalHeight:naturalWidth;
        int rotatedHeight=displaySwapsAxes?naturalWidth:naturalHeight;
        float scale=Math.max((float)width/rotatedWidth,(float)height/rotatedHeight);
        float centerX=width/2f, centerY=height/2f;
        Matrix transform=new Matrix();
        transform.setScale(scale*naturalWidth/width,scale*naturalHeight/height,centerX,centerY);
        transform.postRotate(-90f*rotation,centerX,centerY);
        preview.setTransform(transform);
    }

    private void openCamera(SurfaceTexture texture) {
        if (!resumed || finished || opening || camera!=null) return;
        CameraManager manager=getSystemService(CameraManager.class);
        int version=++epoch;
        try {
            String[] ids=manager.getCameraIdList();
            if (ids.length==0) { note(UrlPolicy.text("No camera available","找不到可用的相机")); return; }
            String selected=ids[0];
            for (String id:ids) {
                Integer facing=manager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING);
                if (facing!=null && facing==CameraCharacteristics.LENS_FACING_BACK) { selected=id; break; }
            }
            CameraCharacteristics characteristics=manager.getCameraCharacteristics(selected);
            StreamConfigurationMap formats=characteristics.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
            if (formats==null) throw new IllegalStateException("Camera formats missing");
            Size picture=selectSize(formats.getOutputSizes(android.graphics.ImageFormat.YUV_420_888));
            Size screen=selectSize(formats.getOutputSizes(SurfaceTexture.class));
            Integer orientation=characteristics.get(CameraCharacteristics.SENSOR_ORIENTATION);
            runOnUiThread(()->{
                if (!resumed || preview.getSurfaceTexture()!=texture) return;
                previewSize=screen;
                sensorOrientation=orientation==null?0:orientation;
                updatePreviewTransform();
            });
            texture.setDefaultBufferSize(screen.getWidth(),screen.getHeight());
            surface=new Surface(texture);
            frames=ImageReader.newInstance(picture.getWidth(),picture.getHeight(),android.graphics.ImageFormat.YUV_420_888,2);
            frames.setOnImageAvailableListener(this::frame,work);
            opening=true;
            manager.openCamera(selected,new CameraDevice.StateCallback() {
                @Override public void onOpened(CameraDevice device) {
                    if (version!=epoch || !resumed || finished) { device.close();return; }
                    camera=device;
                    opening=false;
                    startStream(version,device);
                }
                @Override public void onDisconnected(CameraDevice device) { device.close(); if(version==epoch) cameraError(); }
                @Override public void onError(CameraDevice device,int error) { device.close(); if(version==epoch) cameraError(); }
            },work);
        } catch (Exception error) { cameraError(); }
    }

    private void startStream(int version,CameraDevice device) {
        try {
            Surface output=frames.getSurface();
            CaptureRequest.Builder request=device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
            request.addTarget(surface);
            request.addTarget(output);
            request.set(CaptureRequest.CONTROL_AF_MODE,CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
            device.createCaptureSession(Arrays.asList(surface,output),new CameraCaptureSession.StateCallback() {
                @Override public void onConfigured(CameraCaptureSession ready) {
                    if (version!=epoch || !resumed || finished) { ready.close();return; }
                    session=ready;
                    try { ready.setRepeatingRequest(request.build(),null,work); }
                    catch (Exception error) { cameraError(); }
                }
                @Override public void onConfigureFailed(CameraCaptureSession failed) { failed.close(); if(version==epoch) cameraError(); }
            },work);
        } catch (Exception error) { cameraError(); }
    }

    private void frame(ImageReader reader) {
        try (Image image=reader.acquireLatestImage()) {
            if (image==null || !resumed || finished) return;
            int width=image.getWidth(),height=image.getHeight();
            Image.Plane plane=image.getPlanes()[0];
            ByteBuffer source=plane.getBuffer();
            int stride=plane.getRowStride(),pixel=plane.getPixelStride(),start=source.position();
            if ((height-1)*stride+(width-1)*pixel>=source.remaining()) return;
            byte[] luma=new byte[width*height];
            for (int row=0;row<height;row++) {
                int offset=start+row*stride;
                if (pixel==1) {
                    source.position(offset);
                    source.get(luma,row*width,width);
                } else for (int col=0;col<width;col++) luma[row*width+col]=source.get(offset+col*pixel);
            }
            String link=decode(new BinaryBitmap(new HybridBinarizer(new PlanarYUVLuminanceSource(luma,width,height,0,0,width,height,false))));
            if (link!=null) finishScan(link);
        } catch (IllegalStateException ignored) {}
    }

    private String decode(BinaryBitmap image) {
        try {
            String text=decoder.decodeWithState(image).getText();
            PairingLink.parse(text);
            return text;
        } catch (Exception ignored) { return null; }
        finally { decoder.reset(); }
    }

    @Override protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        if (request==PICK_IMAGE && result==RESULT_OK && data!=null && data.getData()!=null) {
            Uri selected=data.getData();
            work.post(()->decodeFile(selected));
        }
    }

    private void decodeFile(Uri uri) {
        try {
            BitmapFactory.Options options=new BitmapFactory.Options();
            options.inJustDecodeBounds=true;
            try (InputStream input=getContentResolver().openInputStream(uri)) {
                BitmapFactory.decodeStream(input,null,options);
            }
            options.inSampleSize=1;
            while (Math.max(options.outWidth,options.outHeight)/options.inSampleSize>1600) options.inSampleSize*=2;
            options.inJustDecodeBounds=false;
            try (InputStream input=getContentResolver().openInputStream(uri)) {
                Bitmap bitmap=BitmapFactory.decodeStream(input,null,options);
                if (bitmap!=null) {
                    int w=bitmap.getWidth(),h=bitmap.getHeight();
                    int[] pixels=new int[w*h];
                    bitmap.getPixels(pixels,0,w,0,0,w,h);
                    bitmap.recycle();
                    String link=decode(new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(w,h,pixels))));
                    if (link!=null) { finishScan(link);return; }
                }
            }
        } catch (Exception ignored) {}
        note(UrlPolicy.text("No valid Starport pairing QR code found in this image","图片中没有可用的星港配对二维码"));
    }

    private void finishScan(String link) {
        if (finished) return;
        finished=true;
        runOnUiThread(()->{
            if(isFinishing() || isDestroyed())return;
            setResult(RESULT_OK,new Intent().putExtra("link",link));
            finish();
        });
    }

    private void cameraError() { closeCamera(); note(UrlPolicy.text("Camera unavailable. Choose a QR code image from your photos or enter manually.","相机不可用。请从相册选择二维码图片或手动输入。")); }
    private void note(String message) { runOnUiThread(()->instructions.setText(message)); }
    private void closeCamera() {
        epoch++;
        opening=false;
        if (session!=null) { session.close();session=null; }
        if (camera!=null) { camera.close();camera=null; }
        if (frames!=null) { frames.close();frames=null; }
        if (surface!=null) { surface.release();surface=null; }
    }
}
