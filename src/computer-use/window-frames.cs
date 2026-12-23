// Windows Graphics Capture for a single authorized HWND. Never duplicate a
// desktop or monitor. Only the exact verified client rectangle leaves the worker.
namespace WindowPixels {
  using System;
  using System.Diagnostics;
  using System.Runtime.InteropServices;
  using System.Threading;
  using Windows.Graphics;
  using Windows.Graphics.Capture;
  using Windows.Graphics.DirectX;
  using Windows.Graphics.DirectX.Direct3D11;
  using Windows.Graphics.Imaging;
  using Windows.Foundation;
  using System.Runtime.InteropServices.WindowsRuntime;
  using System.Drawing;
  using System.Drawing.Imaging;
  using System.IO;

  internal static class Capture {
    [ComImport,Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface WindowFactory {
      IntPtr CreateForWindow(IntPtr window,ref Guid resultType);
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Bounds { public int left,top,right,bottom; }
    [DllImport("dwmapi",EntryPoint="DwmGetWindowAttribute")]
    static extern int Extended(IntPtr window,int attr,out Bounds bounds,int size);
    [DllImport("user32")]static extern bool GetWindowRect(IntPtr window,out Bounds bounds);
    [DllImport("d3d11")]
    static extern int D3D11CreateDevice(IntPtr adapter,int type,IntPtr module,int flags,IntPtr levels,
      int length,int sdk,out IntPtr device,out int level,IntPtr context);
    [DllImport("d3d11")]
    static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr input,out IntPtr device);

    static IDirect3DDevice Device(){
      IntPtr d=IntPtr.Zero,g=IntPtr.Zero,w=IntPtr.Zero;
      int level;
      try{
        if(D3D11CreateDevice(IntPtr.Zero,1,IntPtr.Zero,0x20,IntPtr.Zero,0,7,out d,out level,IntPtr.Zero)<0)
          Marshal.ThrowExceptionForHR(D3D11CreateDevice(IntPtr.Zero,5,IntPtr.Zero,0x20,IntPtr.Zero,0,7,out d,out level,IntPtr.Zero));
        var iid=new Guid("54EC77FA-1377-44E6-8C32-88FD5F44C84C");
        Marshal.ThrowExceptionForHR(Marshal.QueryInterface(d,ref iid,out g));
        Marshal.ThrowExceptionForHR(CreateDirect3D11DeviceFromDXGIDevice(g,out w));
        return (IDirect3DDevice)Marshal.GetObjectForIUnknown(w);
      }finally{
        if(w!=IntPtr.Zero)Marshal.Release(w);
        if(g!=IntPtr.Zero)Marshal.Release(g);
        if(d!=IntPtr.Zero)Marshal.Release(d);
      }
    }
    static GraphicsCaptureItem Target(IntPtr w){
      var factory=(WindowFactory)WindowsRuntimeMarshal.GetActivationFactory(typeof(GraphicsCaptureItem));
      var iid=new Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760");
      IntPtr item=factory.CreateForWindow(w,ref iid);
      try{return (GraphicsCaptureItem)Marshal.GetObjectForIUnknown(item);}
      finally{if(item!=IntPtr.Zero)Marshal.Release(item);}
    }
    static bool Fits(Bounds b,SizeInt32 s){
      return s.Width==b.right-b.left&&s.Height==b.bottom-b.top;
    }
    static Rectangle Client(IntPtr w,SizeInt32 size,int x,int y,int width,int height){
      Bounds b;
      if((Extended(w,9,out b,16)!=0 || !Fits(b,size))&&(!GetWindowRect(w,out b)||!Fits(b,size)))
        throw new InvalidOperationException("unknown_frame");
      int left=checked(x-b.left),top=checked(y-b.top);
      if(left<0||top<0||width<1||height<1||left>size.Width-width||top>size.Height-height)
        throw new InvalidOperationException("invalid_crop");
      return new Rectangle(left,top,width,height);
    }
    static string Crop(SoftwareBitmap bitmap,SizeInt32 size,Rectangle rect){
      if(bitmap.PixelWidth!=size.Width||bitmap.PixelHeight!=size.Height||
        bitmap.BitmapPixelFormat!=BitmapPixelFormat.Bgra8)return null;
      var pixels=new byte[checked(size.Width*size.Height*4)];
      var buffer=new Windows.Storage.Streams.Buffer((uint)pixels.Length);
      bitmap.CopyToBuffer(buffer);
      if(buffer.Length!=pixels.Length)return null;
      using(var r=Windows.Storage.Streams.DataReader.FromBuffer(buffer))r.ReadBytes(pixels);
      using(var image=new Bitmap(rect.Width,rect.Height,PixelFormat.Format32bppRgb))
      using(var bytes=new MemoryStream()){
        var dest=image.LockBits(new Rectangle(0,0,image.Width,image.Height),ImageLockMode.WriteOnly,PixelFormat.Format32bppRgb);
        bool varied=false;
        try{
          int start=(rect.Top*size.Width+rect.Left)*4;
          for(int y=0;y<rect.Height;y++){
            int row=start+4*size.Width*y;
            if(!varied&&y%Math.Max(1,rect.Height/48)==0){
              for(int x=0;x<rect.Width;x+=Math.Max(1,rect.Width/64)){
                int j=row+4*x;
                if(pixels[start]!=pixels[j]||pixels[start+1]!=pixels[j+1]||pixels[start+2]!=pixels[j+2]){varied=true;break;}
              }
            }
            Marshal.Copy(pixels,row,IntPtr.Add(dest.Scan0,dest.Stride*y),rect.Width*4);
          }
        }finally{image.UnlockBits(dest);}
        if(!varied)return null;
        image.Save(bytes,ImageFormat.Png);
        if(bytes.Length>9*1024*1024)return null;
        return Convert.ToBase64String(bytes.GetBuffer(),0,(int)bytes.Length);
      }
    }
    internal static string Read(IntPtr w,int x,int y,int width,int height){
      if(!GraphicsCaptureSession.IsSupported())return null;
      var clock=Stopwatch.StartNew();
      var item=Target(w);
      var size=item.Size;
      if(size.Width<1||size.Height<1||size.Width>10000||size.Height>10000||
        (long)size.Width*size.Height>12000000)return null;
      var rect=Client(w,size,x,y,width,height);
      using(var device=Device())
      using(var pool=Direct3D11CaptureFramePool.CreateFreeThreaded(device,DirectXPixelFormat.B8G8R8A8UIntNormalized,2,size))
      using(var session=pool.CreateCaptureSession(item)){
        session.IsCursorCaptureEnabled=false;
        session.StartCapture();
        while(clock.ElapsedMilliseconds<700){
          using(var frame=pool.TryGetNextFrame()){
            if(frame==null){Thread.Sleep(10);continue;}
            if(frame.ContentSize.Width!=size.Width||frame.ContentSize.Height!=size.Height)return null;
            var request=SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface);
            try{
              while(request.Status==AsyncStatus.Started&&clock.ElapsedMilliseconds<800)Thread.Sleep(4);
              if(request.Status!=AsyncStatus.Completed){request.Cancel();return null;}
              using(var bitmap=request.GetResults()){
                if(Client(w,size,x,y,width,height)!=rect)return null;
                var png=Crop(bitmap,size,rect);
                if(png!=null)return png;
              }
            }finally{request.Close();}
          }
        }
        return null;
      }
    }
  }
}
