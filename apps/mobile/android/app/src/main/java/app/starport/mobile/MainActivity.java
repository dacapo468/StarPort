package app.starport.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ImageView;
import android.widget.PopupMenu;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    static final int SCAN = 31;
    private static final int UPLOAD = 32;
    private static final int MICROPHONE = 33;
    private static final int BG=0xff0a1321, PANEL=0xff111e33, ACCENT=0xffa1dff8, MUTED=0xffa8bacd;
    private static final int LIMIT_COMPUTERS=24;
    private static String t(String en, String zh) { return UrlPolicy.text(en, zh); }
    private static String routeLabel(String origin) { return UrlPolicy.line(origin, !UrlPolicy.isChinese()); }
    private static String networkHelp() {
        return t("Open Mobile connection on your computer and make sure remote access is on. If the connection is unstable, enter a public HTTPS address under Advanced network settings on your computer.",
            "请在电脑上打开「手机连接」，确认远程通道已开启。若线路不稳定，可在电脑的「高级网络设置」中填写可用的公网 HTTPS 地址。");
    }
    private final Handler ui=new Handler(Looper.getMainLooper());
    private final ExecutorService jobs=Executors.newFixedThreadPool(6);
    private final EndpointProber prober=new EndpointProber();
    private ComputerStore store;
    private OfflineShellCache shell;
    private ConnectivityManager connectivity;
    private NetworkRouteFingerprint observedRoute;
    private final Map<ComputerStore.Computer,TextView> statusViews=new HashMap<>();
    private final Set<String> statusProbes=new HashSet<>();
    private boolean recoveryInFlight,recoveryAgain,workspaceFailed;
    private final Runnable networkChanged=this::onNetworkChanged;
    private void onNetworkChanged() {
        if (web!=null) {
            notifyNetwork();
            recoverWorkspace();
        } else if (!connecting) refreshStatuses();
    }
    private final ConnectivityManager.NetworkCallback networkCallback=new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network network) {
            long handle=network.getNetworkHandle();
            if (observedRoute==null||!observedRoute.matches(handle)) observeRoute(NetworkRouteFingerprint.pending(handle));
        }
        @Override public void onLost(Network network) {
            if (observedRoute!=null&&observedRoute.matches(network.getNetworkHandle())) observeRoute(null);
        }
        @Override public void onCapabilitiesChanged(Network network,NetworkCapabilities capabilities) {
            long handle=network.getNetworkHandle();
            if (observedRoute!=null&&observedRoute.matches(handle)) observeRoute(route(handle,capabilities));
        }
    };

    private static NetworkRouteFingerprint route(long handle,NetworkCapabilities capabilities) {
        return capabilities==null?NetworkRouteFingerprint.pending(handle):
            NetworkRouteFingerprint.capture(handle,capabilities::hasTransport,capabilities::hasCapability);
    }

    private void observeRoute(NetworkRouteFingerprint route) {
        boolean changed=NetworkRouteFingerprint.changed(observedRoute,route);
        observedRoute=route;
        if (!changed) return;
        ui.removeCallbacks(networkChanged);
        ui.postDelayed(networkChanged,650);
    }
    private WebView web;
    private PermissionRequest microphone;
    private WebView microphoneView;
    private String allowedMicrophoneOrigin;
    private boolean awaitingMicrophone;
    private AlertDialog microphoneDialog;
    private AlertDialog manualDialog;
    private ValueCallback<Uri[]> upload;
    private ComputerStore.Computer current;
    private volatile RouteHandoff handoff;
    private String bridgeKey;
    private int generation;
    private boolean connecting, foreground;

    private static final class RouteHandoff {
        final WebView source;
        final ComputerStore.Computer computer;
        final String origin;
        final List<String> outbox=new ArrayList<>();
        volatile WebView target;
        String chat="";
        String drafts="{}";
        RouteHandoff(WebView source,ComputerStore.Computer computer,String origin) {
            this.source=source;this.computer=computer;this.origin=origin;
        }
    }

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);
        store=new ComputerStore(this);
        shell=new OfflineShellCache(getFilesDir());
        connectivity=getSystemService(ConnectivityManager.class);
        if (connectivity!=null) {
            try {
                Network active=connectivity.getActiveNetwork();
                if (active!=null) observedRoute=route(active.getNetworkHandle(),connectivity.getNetworkCapabilities(active));
                connectivity.registerDefaultNetworkCallback(networkCallback,ui);
            }
            catch (RuntimeException unavailable) { connectivity=null; }
        }
        List<ComputerStore.Computer> computers=store.all();
        if (!"app.starport.mobile.TEST".equals(getIntent().getAction())&&!computers.isEmpty()&&hasShell(computers.get(0))) {
            openComputer(computers.get(0));
        } else showComputers();
        handleTestIntent(getIntent());
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleTestIntent(intent);
    }

    private void handleTestIntent(Intent intent) {
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE)==0 ||
                !"app.starport.mobile.TEST".equals(intent.getAction())) return;
        if (intent.getBooleanExtra("testOpenHub",false)) showComputers();
        String link=intent.getStringExtra("testPairUrl");
        if (link != null) {
            try {
                PairingLink pair=PairingLink.parse(link);
                for (String url:pair.urls) {
                    if (!"127.0.0.1".equals(URI.create(url).getHost())) return;
                }
                pairLink(link);
            } catch (Exception error) { showError(t("Invalid test pairing link", "测试配对链接无效")); }
        }
    }

    @Override protected void onResume() {
        super.onResume();
        foreground=true;
        if (microphone!=null && !awaitingMicrophone && microphoneDialog==null) finishMicrophone(true);
        if (web != null) { web.onResume();recoverWorkspace(); }
        else if (!connecting && manualDialog == null) refreshStatuses();
        ui.removeCallbacks(periodic);
        ui.postDelayed(periodic,18000);
    }

    @Override protected void onPause() {
        foreground=false;
        ui.removeCallbacks(periodic);
        if (web != null) {
            if (microphone==null) web.evaluateJavascript("window.StarportVoice?.cancel?.()",null);
            web.onPause();
        }
        super.onPause();
    }

    private final Runnable periodic=new Runnable() {
        @Override public void run() {
            if (!foreground) return;
            if (web==null && !connecting && manualDialog==null) refreshStatuses();
            if (workspaceFailed) recoverWorkspace();
            ui.postDelayed(this,18000);
        }
    };

    @Override protected void onDestroy() {
        if (connectivity!=null) connectivity.unregisterNetworkCallback(networkCallback);
        disposeWeb();
        ui.removeCallbacksAndMessages(null);
        jobs.shutdownNow();
        prober.close();
        super.onDestroy();
    }

    private int dp(float value) { return Math.round(value*getResources().getDisplayMetrics().density); }

    private GradientDrawable background(int color,int border,int radius) {
        GradientDrawable shape=new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        if (border!=0) shape.setStroke(dp(1),border);
        return shape;
    }

    private TextView label(String text,int size,int color) {
        TextView view=new TextView(this);
        view.setText(text);
        view.setTextSize(size);
        view.setTextColor(color);
        return view;
    }

    private Button button(String text, boolean primary, View.OnClickListener action) {
        Button view=new Button(this);
        view.setAllCaps(false);
        view.setText(text);
        view.setTextColor(primary?BG:ACCENT);
        view.setBackground(background(primary?ACCENT:PANEL,primary?0:0xff365272,9));
        view.setMinHeight(dp(48));
        view.setPadding(dp(12),0,dp(12),0);
        view.setOnClickListener(action);
        return view;
    }

    private void showComputers() {
        if (isFinishing() || isDestroyed()) return;
        ++generation;
        statusViews.clear();
        statusProbes.clear();
        handoff=null;
        connecting=false;
        disposeWeb();
        current=null;

        ScrollView scroll=new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(BG);
        LinearLayout stack=new LinearLayout(this);
        stack.setOrientation(LinearLayout.VERTICAL);
        stack.setPadding(dp(20),dp(28),dp(20),dp(24));
        scroll.addView(stack);

        TextView title=label(t("My computers","我的电脑"),29,Color.WHITE);
        title.setTypeface(null,Typeface.BOLD);
        stack.addView(title);
        TextView subtitle=label("Starport",13,ACCENT);
        stack.addView(subtitle);
        List<ComputerStore.Computer> values=store.all();
        if (values.isEmpty()) {
            TextView empty=label(t("Open Mobile connection on your computer, then scan the QR code or enter the pairing code.","在电脑上打开「手机连接」，扫码或输入配对码。"),15,MUTED);
            empty.setPadding(0,dp(24),0,dp(12));
            stack.addView(empty);
        }
        for (ComputerStore.Computer computer : values) {
            LinearLayout card=new LinearLayout(this);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setPadding(dp(14),dp(12),dp(14),dp(12));
            card.setBackground(background(PANEL,0xff263f59,10));
            LinearLayout.LayoutParams spacing=new LinearLayout.LayoutParams(-1,-2);
            spacing.topMargin=dp(10);
            stack.addView(card,spacing);
            LinearLayout head=new LinearLayout(this);
            head.setGravity(Gravity.CENTER_VERTICAL);
            TextView name=label(computer.label(),17,Color.WHITE);
            name.setTypeface(null,Typeface.BOLD);
            head.addView(name,new LinearLayout.LayoutParams(0,-2,1));
            Button menu=button("⋯",false,v -> showMenu(v,computer));
            menu.setContentDescription(t("Manage ","管理 ")+computer.label());
            head.addView(menu,new LinearLayout.LayoutParams(dp(48),dp(44)));
            card.addView(head);
            TextView status=label(hasShell(computer)?t("●  Local cache available","●  可查看本地缓存"):"●  "+routeLabel(computer.activeUrl),13,MUTED);
            card.addView(status);
            card.setFocusable(true);
            card.setOnClickListener(v -> openComputer(computer));
            card.setOnLongClickListener(v -> { showMenu(v,computer); return true; });
            statusViews.put(computer,status);
        }
        LinearLayout actions=new LinearLayout(this);
        actions.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams row=new LinearLayout.LayoutParams(-1,-2);
        row.topMargin=dp(22);
        stack.addView(actions,row);
        Button scan=button(values.isEmpty()?t("Scan to connect","扫码连接电脑"):t("Scan to add computer","扫码添加电脑"),true,v->scan());
        Button manual=button(t("Manual pairing","手动配对"),false,v->showManual());
        LinearLayout.LayoutParams first=new LinearLayout.LayoutParams(0,dp(48),1);
        first.rightMargin=dp(10);
        actions.addView(scan,first);
        actions.addView(manual,new LinearLayout.LayoutParams(0,dp(48),1));
        setContentView(scroll);
        refreshStatuses();
    }

    private void refreshStatuses() {
        statusViews.forEach((computer,status)->refreshStatus(generation,computer,status));
    }

    private boolean hasShell(ComputerStore.Computer computer) {
        return shell.read(computer.computerId,computer.activeUrl,computer.activeUrl+"/")!=null;
    }

    private void refreshStatus(int version,ComputerStore.Computer computer,TextView status) {
        if(!statusProbes.add(computer.computerId))return;
        List<String> urls=new ArrayList<>(computer.urls);
        jobs.execute(()->{
            try {
                EndpointProber.Endpoint endpoint=prober.find(urls,computer.computerId,computer.deviceToken,computer.activeUrl);
                JSONObject values=endpoint.status;
                ui.post(()->{
                    if (generation!=version) return;
                    statusProbes.remove(computer.computerId);
                    store.syncUrls(computer,endpoint);
                    status.setTextColor(0xff82ddb3);
                    int active=values.optInt("activeTasks"), approvals=values.optInt("awaitingApproval"), asking=values.optInt("asking");
                    status.setText(t("●  Online · "+routeLabel(endpoint.origin)+" · "+active+" running · "+approvals+(approvals==1?" approval":" approvals")+" · "+asking+(asking==1?" question":" questions"),
                        "●  在线 · "+UrlPolicy.line(endpoint.origin)+" · "+active+" 个任务 · "+approvals+" 项待批准 · "+asking+" 个提问"));
                });
            } catch (Exception error) {
                ui.post(()->{
                    if (generation!=version) return;
                    statusProbes.remove(computer.computerId);
                    if (needsPairing(error)) {
                        purgeComputer(computer);
                        store.remove(computer);
                        showComputers();
                        showError(t("Connection lost. Pair "+computer.label()+" again.","连接已断开，请重新配对 "+computer.label()+"。"));
                        return;
                    }
                    status.setTextColor(MUTED);
                    status.setText(hasShell(computer)?t("●  Offline · Local cache available","●  离线 · 可查看本地缓存"):t("●  Offline · ","●  离线 · ")+routeLabel(computer.activeUrl));
                });
            }
        });
    }

    private void showMenu(View view,ComputerStore.Computer computer) {
        PopupMenu menu=new PopupMenu(this,view);
        menu.getMenu().add(t("Rename","重命名")).setOnMenuItemClickListener(item->{
            EditText name=edit(t("Display name","显示名称"),InputType.TYPE_CLASS_TEXT);
            name.setText(computer.label());
            new AlertDialog.Builder(this).setTitle(t("Rename computer","重命名电脑")).setView(name)
                .setNegativeButton(t("Cancel","取消"),null).setPositiveButton(t("Save","保存"),(dialog,which)->{
                    String value=name.getText().toString().trim();
                    if (value.length()>80) { showError(t("Name can be up to 80 characters","名称最多 80 个字符")); return; }
                    computer.alias=value;
                    store.save(computer,false);
                    showComputers();
                }).show();
            return true;
        });
        menu.getMenu().add(t("Refresh","刷新")).setOnMenuItemClickListener(item->{ refreshStatuses(); return true; });
        menu.getMenu().add(t("Remove","移除")).setOnMenuItemClickListener(item->{
            new AlertDialog.Builder(this).setTitle(t("Remove "+computer.label()+"?","移除 "+computer.label()+"？"))
                .setNegativeButton(t("Cancel","取消"),null).setPositiveButton(t("Remove","移除"),(dialog,which)->{
                    purgeComputer(computer);
                    store.remove(computer);
                    showComputers();
                }).show();
            return true;
        });
        menu.show();
    }

    private EditText edit(String hint,int inputType) {
        EditText view=new EditText(this);
        view.setSingleLine(true);
        view.setHint(hint);
        view.setInputType(inputType);
        return view;
    }

    private void showManual() {
        if (manualDialog != null) return;
        LinearLayout fields=new LinearLayout(this);
        fields.setOrientation(LinearLayout.VERTICAL);
        fields.setPadding(dp(22),0,dp(22),0);
        EditText link=edit(t("Paste pairing link","粘贴配对链接"),InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_URI);
        EditText origin=edit(t("Computer address, e.g., https://xxx.ts.net or 192.168.1.10:3211","电脑地址，如 https://xxx.ts.net 或 192.168.1.10:3211"),InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_URI);
        EditText code=edit(t("8-character pairing code","8 位配对码"),InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS);
        fields.addView(link);
        fields.addView(origin);
        fields.addView(code);
        AlertDialog dialog=new AlertDialog.Builder(this).setTitle(t("Manual pairing","手动配对")).setView(fields)
            .setNegativeButton(t("Cancel","取消"),null).setPositiveButton(t("Pair","配对"),null).show();
        manualDialog=dialog;
        dialog.setOnDismissListener(ignored->manualDialog=null);
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view->{
            String pasted=link.getText().toString().trim();
            if (!pasted.isEmpty()) {
                if (pairLink(pasted)) dialog.dismiss();
                return;
            }
            String host=origin.getText().toString().trim(), key=code.getText().toString().trim();
            try {
                if (!key.replace("-","").matches("[A-Za-z0-9]{8}")) throw new IllegalArgumentException(t("Enter the 8-character pairing code","请输入 8 位配对码"));
                String route=UrlPolicy.normalizeManualOrigin(host);
                dialog.dismiss();
                pair(Collections.singletonList(route),null,"code",key);
            } catch (Exception error) { showError(error.getMessage()); }
        });
    }

    private boolean pairLink(String value) {
        try {
            PairingLink link=PairingLink.parse(value);
            pair(link.urls,link.computerId,"secret",link.secret);
            return true;
        } catch (Exception error) { showError(t("Could not read Starport pairing link","无法读取星港配对链接")); return false; }
    }

    private void pair(List<String> origins,String expectedId,String kind,String secret) {
        if (connecting) return;
        if (store.all().size()>=LIMIT_COMPUTERS &&
                store.all().stream().noneMatch(computer->computer.computerId.equals(expectedId))) {
            showError(t("Remove a computer first","请先移除一台电脑")); return;
        }
        int version=begin(t("Pairing…","正在配对…"));
        jobs.execute(()->{
            try {
                EndpointProber.Endpoint endpoint=prober.find(origins,expectedId,null);
                JSONObject payload=new JSONObject().put(kind,secret).put("deviceName",(android.os.Build.MANUFACTURER+" "+android.os.Build.MODEL).trim())
                    .put("platform",isHarmony()?"HarmonyOS":"Android");
                JSONObject response=EndpointProber.request(endpoint.origin,"POST","pair",null,payload).data;
                if (!endpoint.status.getString("computerId").equals(response.getString("computerId"))) {
                    throw new IllegalStateException(t("Computer identity changed","电脑标识已变化"));
                }
                ComputerStore.Computer computer=ComputerStore.Computer.paired(response,endpoint.origin,origins);
                ui.post(()->{
                    if (generation!=version || isFinishing()) return;
                    for (ComputerStore.Computer saved:store.all()) {
                        if (saved.computerId.equals(computer.computerId)) computer.alias=saved.alias;
                    }
                    store.save(computer,true);
                });
                startSession(version,computer,endpoint.origin);
            } catch (Exception error) { connectionFailed(version,null,error); }
        });
    }

    private boolean isHarmony() {
        try {
            Object brand=Class.forName("com.huawei.system.BuildEx").getMethod("getOsBrand").invoke(null);
            return "Harmony".equalsIgnoreCase(String.valueOf(brand));
        } catch (ReflectiveOperationException | LinkageError ignored) { return false; }
    }

    private void openComputer(ComputerStore.Computer computer) {
        if (connecting) return;
        if (hasShell(computer)) {
            ++generation;
            computer.lastUsedAt=System.currentTimeMillis();
            store.save(computer,true);
            showWorkspace(computer);
            recoverWorkspace();
            return;
        }
        int version=begin(t("Connecting to "+computer.label()+"…","正在连接 "+computer.label()+"…"));
        List<String> urls=new ArrayList<>(computer.urls);
        jobs.execute(()->{
            try {
                EndpointProber.Endpoint endpoint=prober.find(urls,computer.computerId,computer.deviceToken,computer.activeUrl);
                ui.post(()->{
                    if (generation==version && !isFinishing()) store.syncUrls(computer,endpoint);
                });
                startSession(version,computer,endpoint.origin);
            } catch (Exception error) { connectionFailed(version,computer,error); }
        });
    }

    private int begin(String text) {
        int version=++generation;
        connecting=true;
        LinearLayout waiting=new LinearLayout(this);
        waiting.setOrientation(LinearLayout.VERTICAL);
        waiting.setGravity(Gravity.CENTER);
        waiting.setBackgroundColor(BG);
        ImageView icon=new ImageView(this);
        icon.setImageResource(R.drawable.starport_waiting);
        waiting.addView(icon,new LinearLayout.LayoutParams(dp(76),dp(76)));
        TextView status=label(text,14,ACCENT);
        status.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams caption=new LinearLayout.LayoutParams(-2,-2);
        caption.topMargin=dp(24);
        waiting.addView(status,caption);
        setContentView(waiting);
        return version;
    }

    private EndpointProber.Reply session(ComputerStore.Computer computer,String origin) throws Exception {
        EndpointProber.Reply session=EndpointProber.request(origin,"POST","session",computer.deviceToken,new JSONObject());
        if (!computer.computerId.equals(session.data.getString("computerId")) ||
                !computer.deviceId.equals(session.data.getString("deviceId")) || session.cookie==null ||
                !session.cookie.startsWith("starport_device="+computer.deviceToken+";")) {
            throw new IllegalStateException(t("Could not start device session","未能建立设备会话"));
        }
        return session;
    }

    private void startSession(int version,ComputerStore.Computer computer,String origin) throws Exception {
        EndpointProber.Reply session=session(computer,origin);
        ui.post(()->{
            if (generation!=version || isFinishing()) return;
            CookieManager manager=CookieManager.getInstance();
            manager.setAcceptCookie(true);
            manager.setCookie(origin+"/",session.cookie,saved->{
                if (generation!=version || isFinishing()) return;
                if (!Boolean.TRUE.equals(saved)) {
                    connectionFailed(version,computer,new IllegalStateException(t("Could not save device session","无法保存设备会话")));
                    return;
                }
                manager.flush();
                computer.activeUrl=origin;
                computer.lastUsedAt=System.currentTimeMillis();
                store.save(computer,true);
                showWorkspace(computer);
            });
        });
    }

    private static boolean needsPairing(Exception error) {
        if (!(error instanceof EndpointProber.Failure)) return false;
        String code=((EndpointProber.Failure)error).code;
        return "DEVICE_REVOKED".equals(code) || "DEVICE_AUTH_REQUIRED".equals(code);
    }

    private void connectionFailed(int version,ComputerStore.Computer computer,Exception error) {
        ui.post(()->{
            if (generation!=version || isFinishing()) return;
            if (computer!=null && needsPairing(error)) {
                authRequired(computer,((EndpointProber.Failure)error).code);
                return;
            }
            showComputers();
            showError(error.getMessage()+"\n\n"+networkHelp());
        });
    }

    private void showWorkspace(ComputerStore.Computer computer) {
        showWorkspace(computer,null);
    }

    private void showWorkspace(ComputerStore.Computer computer,WebView existing) {
        resetMicrophone();
        if (existing==null) disposeWeb();
        else {
            existing.stopLoading();
            existing.removeJavascriptInterface("StarportAndroidBridge");
        }
        current=computer;
        workspaceFailed=false;
        connecting=false;
        final String origin=computer.activeUrl;
        Set<String> known=new HashSet<>(getPreferences(MODE_PRIVATE).getStringSet("origins-"+computer.computerId,Collections.emptySet()));
        known.add(origin);
        getPreferences(MODE_PRIVATE).edit().putStringSet("origins-"+computer.computerId,known).apply();
        final int shellVersion=shell.revision(computer.computerId);
        bridgeKey=UUID.randomUUID().toString()+UUID.randomUUID();
        WebView view=existing==null?new WebView(this):existing;
        web=view;
        view.setBackgroundColor(BG);
        view.getSettings().setJavaScriptEnabled(true);
        view.getSettings().setDomStorageEnabled(true);
        view.getSettings().setAllowFileAccess(false);
        view.getSettings().setAllowContentAccess(false);
        view.getSettings().setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(view,false);
        view.addJavascriptInterface(new WorkbenchBridge(view,origin,bridgeKey),"StarportAndroidBridge");
        view.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView w,WebResourceRequest request) {
                if (UrlPolicy.sameOrigin(origin,request.getUrl().toString())) return false;
                if (request.isForMainFrame() && request.hasGesture()) external(request.getUrl());
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView w,WebResourceRequest request) {
                String url=request.getUrl().toString();
                if (!UrlPolicy.allowsResource(origin,url)) return new WebResourceResponse("text/plain","UTF-8",403,"Origin blocked",
                    Collections.emptyMap(),new ByteArrayInputStream(new byte[0]));
                if (!OfflineShellCache.eligible(origin,url,request.getMethod())) return null;
                OfflineShellCache.Entry cached=shell.read(computer.computerId,origin,url);
                if (cached!=null&&OfflineShellCache.cacheFirst(url)) return shellResponse(cached);
                try {
                    OfflineShellCache.Entry fetched=fetchShell(computer,shellVersion,origin,url);
                    if(fetched!=null)return shellResponse(fetched);
                } catch (IOException error) { if(cached!=null)return shellResponse(cached); }
                return null;
            }
            @Override public void onPageFinished(WebView w,String url) {
                if (web==w && UrlPolicy.sameOrigin(origin,url)) {
                    attachBridge(w,origin,bridgeKey);
                    acceptHandoff(w);
                }
            }
            @Override public void onPageCommitVisible(WebView w,String url) {
                if (web==w && UrlPolicy.sameOrigin(origin,url)) attachBridge(w,origin,bridgeKey);
            }
            @Override public void onReceivedError(WebView w,WebResourceRequest request,WebResourceError error) {
                if (web!=w || !request.isForMainFrame() || !UrlPolicy.sameOrigin(origin,request.getUrl().toString())) return;
                workspaceFailed=true;
                notifyNetwork();
                recoverWorkspace();
            }
        });
        view.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) {
                String[] requested=request.getResources();
                if (microphone!=null || awaitingMicrophone || !foreground || requested.length!=1 ||
                    !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(requested[0]) ||
                    !validMicrophone(view,request)) { request.deny(); return; }
                microphone=request;
                microphoneView=view;
                if (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)!=PackageManager.PERMISSION_GRANTED) {
                    awaitingMicrophone=true;
                    requestPermissions(new String[]{android.Manifest.permission.RECORD_AUDIO},MICROPHONE);
                } else if (origin.equals(allowedMicrophoneOrigin)) finishMicrophone(true);
                else {
                    microphoneDialog=new AlertDialog.Builder(MainActivity.this)
                        .setTitle(t("Allow dictation?","允许语音输入？"))
                        .setMessage(t("Send microphone audio to your paired computer for offline transcription.",
                            "仅在听写期间将录音发送到配对电脑进行离线识别。")+"\n"+origin)
                        .setPositiveButton(t("Allow","允许"),(dialog,which)->finishMicrophone(true))
                        .setNegativeButton(t("Cancel","取消"),(dialog,which)->finishMicrophone(false))
                        .setOnCancelListener(dialog->finishMicrophone(false)).show();
                }
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                if (microphone==request) clearMicrophone();
            }
            @Override public boolean onShowFileChooser(WebView w,ValueCallback<Uri[]> callback,FileChooserParams params) {
                if (upload!=null) upload.onReceiveValue(null);
                upload=callback;
                try { startActivityForResult(params.createIntent(),UPLOAD); }
                catch (ActivityNotFoundException error) { upload=null; callback.onReceiveValue(null); showError(t("No file chooser available","找不到文件选择器")); }
                return true;
            }
        });
        view.setDownloadListener((url,userAgent,disposition,mime,length)->{
            if (!UrlPolicy.sameOrigin(origin,url)) { showError(t("Save this download from the webpage instead","这项下载需要在网页中另存")); return; }
            try {
                String filename=URLUtil.guessFileName(url,disposition,mime);
                String path=Uri.parse(url).getPath();
                if (path!=null&&path.startsWith("/api/chat-export-download/")&&disposition!=null) {
                    String marker="filename*=UTF-8''";
                    int encodedName=disposition.lastIndexOf(marker);
                    if (encodedName>=0) {
                        String decoded=Uri.decode(disposition.substring(encodedName+marker.length()));
                        if (!decoded.isEmpty()&&!decoded.contains("/")&&!decoded.contains("\\")) filename=decoded;
                    }
                }
                DownloadManager.Request request=new DownloadManager.Request(Uri.parse(url));
                String cookies=CookieManager.getInstance().getCookie(url);
                if (cookies!=null) request.addRequestHeader("Cookie",cookies);
                request.setTitle(filename).setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS,filename);
                if (mime!=null) request.setMimeType(mime);
                getSystemService(DownloadManager.class).enqueue(request);
            } catch (RuntimeException error) { showError(t("Could not save download","无法保存下载")); }
        });
        if (existing==null) setContentView(view);
        String cookie="starport_device="+computer.deviceToken+"; Path=/; HttpOnly; SameSite=Strict"+
            (origin.startsWith("https:")?"; Secure":"");
        CookieManager.getInstance().setCookie(origin+"/",cookie,saved->{
            if (web==view) view.loadUrl(origin+"/",Collections.singletonMap("X-Starport-Device",computer.deviceToken));
        });
    }

    private void attachBridge(WebView view,String origin,String key) {
        String script="(()=>{if(location.origin!=="+JSONObject.quote(origin)+")return;const n="+JSONObject.quote(key)+
            ";window.StarportMobileHost={openComputers:()=>StarportAndroidBridge.openComputers(n),"+
            "onAuthRequired:c=>StarportAndroidBridge.onAuthRequired(n,c)};const code=document.querySelector('meta[name=starport-device-code]');"+
            "const error=code?.content||document.getElementById('mobile-auth-banner')?.dataset.code;"+
            "if(error)window.StarportMobileHost.onAuthRequired(error);})()";
        view.evaluateJavascript(script,null);
    }

    private static WebResourceResponse shellResponse(OfflineShellCache.Entry entry) {
        Map<String,String> headers=new HashMap<>();
        headers.put("Cache-Control","no-store");
        headers.put("X-Content-Type-Options","nosniff");
        if (!entry.csp.isEmpty()) headers.put("Content-Security-Policy",entry.csp);
        return new WebResourceResponse(entry.type.split(";",2)[0],
            entry.type.contains("charset=utf-8")?"UTF-8":null,200,"OK",headers,new ByteArrayInputStream(entry.body));
    }

    private OfflineShellCache.Entry fetchShell(ComputerStore.Computer computer,int version,String origin,String url) throws IOException {
        HttpURLConnection request=(HttpURLConnection)new URL(url).openConnection();
        request.setInstanceFollowRedirects(false);
        request.setConnectTimeout(3500);
        request.setReadTimeout(5000);
        request.setRequestProperty("X-Starport-Device",computer.deviceToken);
        try {
            int status=request.getResponseCode();
            if (status!=200) return null;
            String type=request.getContentType(),csp=request.getHeaderField("Content-Security-Policy");
            if (type==null||request.getContentLengthLong()>OfflineShellCache.MAX_ENTRY) return null;
            try (InputStream input=request.getInputStream();ByteArrayOutputStream output=new ByteArrayOutputStream()) {
                byte[] buffer=new byte[8192];
                for(int size;(size=input.read(buffer))!=-1;) {
                    if(output.size()+size>OfflineShellCache.MAX_ENTRY)return null;
                    output.write(buffer,0,size);
                }
                byte[] bytes=output.toByteArray();
                if (url.equals(origin+"/")&&!new String(bytes,StandardCharsets.UTF_8)
                    .contains("name=\"starport-computer-id\" content=\""+computer.computerId+"\"")) return null;
                OfflineShellCache.Entry entry=new OfflineShellCache.Entry(type,csp==null?"":csp,bytes,System.currentTimeMillis());
                shell.write(computer.computerId,version,origin,url,status,entry);
                return entry;
            }
        } finally { request.disconnect(); }
    }

    private void notifyNetwork() {
        if (web!=null) web.evaluateJavascript("window.StarportMobileNetwork?.onChange()",null);
    }

    private void recoverWorkspace() {
        if (web==null||current==null||isDestroyed()||isFinishing()) return;
        if (handoff!=null&&handoff.source==web&&handoff.target==null) return;
        if (recoveryInFlight) { recoveryAgain=true;return; }
        recoveryInFlight=true;
        final int version=generation;
        final ComputerStore.Computer computer=current;
        final String preferred=computer.activeUrl;
        final int shellVersion=shell.revision(computer.computerId);
        final List<String> urls=new ArrayList<>(computer.urls);
        final WebView owner=web;
        final Future<EndpointProber.Reply> preferredSession=jobs.submit(()->session(computer,preferred));
        jobs.execute(()->{
            try {
                EndpointProber.Endpoint endpoint=prober.find(urls,computer.computerId,computer.deviceToken,preferred);
                EndpointProber.Reply reply;
                if (preferred.equals(endpoint.origin)) {
                    try { reply=preferredSession.get(); }
                    catch (java.util.concurrent.ExecutionException error) {
                        if (error.getCause() instanceof Exception) throw (Exception)error.getCause();
                        throw error;
                    }
                } else reply=session(computer,endpoint.origin);
                final String cookie=reply.cookie;
                ui.post(()->{
                    if (generation!=version||web!=owner) return;
                    CookieManager.getInstance().setCookie(endpoint.origin+"/",cookie,saved->{
                        if (generation!=version||web!=owner||!Boolean.TRUE.equals(saved))return;
                        store.syncUrls(computer,endpoint);
                        if (!preferred.equals(endpoint.origin)) {
                            switchRoute(owner,computer,endpoint.origin);
                        } else if (workspaceFailed) {
                            workspaceFailed=false;
                            owner.loadUrl(preferred+"/");
                        } else notifyNetwork();
                    });
                });
                if (!jobs.isShutdown()) jobs.execute(()->refreshShell(computer,shellVersion,endpoint.origin));
            } catch (Exception error) {
                if (needsPairing(error)) ui.post(()->{
                    if (generation==version&&web==owner) authRequired(computer,((EndpointProber.Failure)error).code);
                });
            } finally {
                preferredSession.cancel(true);
                ui.post(()->{
                    recoveryInFlight=false;
                    if (recoveryAgain) { recoveryAgain=false;recoverWorkspace(); }
                });
            }
        });
    }

    private void refreshShell(ComputerStore.Computer computer,int version,String origin) {
        try {
            OfflineShellCache.Entry updated=fetchShell(computer,version,origin,origin+"/");
            if (updated==null) return;
            for(String dependency:shell.missing(computer.computerId,origin,updated)) {
                if (shell.revision(computer.computerId)!=version) return;
                fetchShell(computer,version,origin,dependency);
            }
        } catch (IOException ignored) {}
    }

    private void switchRoute(WebView owner,ComputerStore.Computer computer,String origin) {
        RouteHandoff previous=handoff;
        if (previous!=null&&previous.source==owner&&previous.target==null) return;
        RouteHandoff move=new RouteHandoff(owner,computer,origin);
        if (previous!=null) { move.outbox.addAll(previous.outbox);move.chat=previous.chat;move.drafts=previous.drafts; }
        handoff=move;
        String key=JSONObject.quote(bridgeKey);
        owner.evaluateJavascript("(()=>{const offline=window.StarportMobileOffline;if(!offline)return;"+
            "const chat=window.StarportMobileNetwork?.currentChat()||'';"+
            "StarportAndroidBridge.handoffDraftSnapshot("+key+",chat,JSON.stringify(window.StarportDrafts?.exportState()||{}));"+
            "offline.exportOutbox().then(rows=>{for(const row of rows)StarportAndroidBridge.handoffRow("+key+
            ",JSON.stringify(row));StarportAndroidBridge.handoffReady("+key+",chat);});})()",null);
        ui.postDelayed(()->finishHandoff(move),1500);
    }

    private void finishHandoff(RouteHandoff move) {
        if (handoff!=move||move.source!=web||move.target!=null) return;
        move.computer.activeUrl=move.origin;
        store.save(move.computer,true);
        move.target=web;
        showWorkspace(move.computer,move.source);
    }

    private void acceptHandoff(WebView owner) {
        RouteHandoff move=handoff;
        if (move==null||move.target!=owner||workspaceFailed) return;
        handoff=null;
        owner.clearHistory();
        for(String row:move.outbox) owner.evaluateJavascript("window.StarportMobileOffline?.importOutbox("+row+")",null);
        if (!move.chat.isEmpty()) owner.evaluateJavascript("if(!window.StarportStartingChat){window.StarportStartingChat="+
            JSONObject.quote(move.chat)+";window.StarportMobileNetwork?.restoreChat(window.StarportStartingChat);}",null);
    }

    private void purgeComputer(ComputerStore.Computer computer) {
        shell.clear(computer.computerId);
        Set<String> origins=new HashSet<>(computer.urls);
        origins.add(computer.activeUrl);
        origins.addAll(getPreferences(MODE_PRIVATE).getStringSet("origins-"+computer.computerId,Collections.emptySet()));
        getPreferences(MODE_PRIVATE).edit().remove("origins-"+computer.computerId).apply();
        CookieManager manager=CookieManager.getInstance();
        for (String origin:origins) {
            manager.setCookie(origin+"/","starport_device=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict"+
                (origin.startsWith("https:")?"; Secure":""));
            // IndexedDB storage is origin scoped. Run deletion locally even when the host is offline.
            WebView cleaner=new WebView(this);
            cleaner.getSettings().setJavaScriptEnabled(true);
            cleaner.getSettings().setDomStorageEnabled(true);
            cleaner.getSettings().setBlockNetworkLoads(true);
            cleaner.setWebViewClient(new WebViewClient() {
                @Override public void onPageFinished(WebView view,String url) {
                    view.evaluateJavascript("if(location.origin==="+JSONObject.quote(origin)+
                        "){indexedDB.deleteDatabase("+JSONObject.quote("starport-mobile-"+computer.computerId)+");"+
                        "for(const key of Object.keys(localStorage))if(key==='hub-chat'||key==='starport-language'||"+
                        "key==='starport-mobile-language-override'||key.startsWith('hub-draft-')||"+
                        "key.startsWith('starport-draft-')||key.startsWith('starport-attachments-hub-draft-'))localStorage.removeItem(key);}",null);
                }
            });
            cleaner.loadDataWithBaseURL(origin+"/","<!doctype html><title>Starport</title>","text/html","UTF-8",null);
            ui.postDelayed(cleaner::destroy,5000);
        }
    }

    public final class WorkbenchBridge {
        private final WebView owner;
        private final String origin,key;
        WorkbenchBridge(WebView owner,String origin,String key) { this.owner=owner; this.origin=origin; this.key=key; }
        private void run(String secret,Runnable method) {
            if (!key.equals(secret)) return;
            ui.post(()->{
                if (web!=owner || !key.equals(bridgeKey) || owner.getUrl()==null ||
                        !UrlPolicy.sameOrigin(origin,owner.getUrl())) return;
                method.run();
            });
        }
        @JavascriptInterface public void openComputers(String secret) { run(secret,()->showComputers()); }
        @JavascriptInterface public String initialHandoff() {
            RouteHandoff move=handoff;
            if (move==null||move.target!=owner||!move.origin.equals(origin)) return "";
            return "{\"chat\":"+JSONObject.quote(move.chat)+",\"drafts\":"+move.drafts+"}";
        }
        @JavascriptInterface public void handoffDraftSnapshot(String secret,String chat,String drafts) {
            run(secret,()->{
                if (handoff==null||handoff.source!=owner||handoff.target!=null) return;
                if (chat!=null&&chat.matches("[\\w-]{1,100}")) handoff.chat=chat;
                try { handoff.drafts=new JSONObject(drafts).toString(); }
                catch (Exception ignored) {}
            });
        }
        @JavascriptInterface public void handoffRow(String secret,String row) {
            if (row==null||row.length()>610000) return;
            run(secret,()->{
                if (handoff==null||handoff.source!=owner||handoff.target!=null) return;
                try { handoff.outbox.add(new JSONObject(row).toString()); }
                catch (org.json.JSONException ignored) {}
            });
        }
        @JavascriptInterface public void handoffReady(String secret,String chat) {
            run(secret,()->{
                if (handoff==null||handoff.source!=owner||handoff.target!=null) return;
                if (chat!=null&&chat.matches("[\\w-]{1,100}")) handoff.chat=chat;
                finishHandoff(handoff);
            });
        }
        @JavascriptInterface public void onAuthRequired(String secret,String code) {
            if ("DEVICE_REVOKED".equals(code) || "DEVICE_AUTH_REQUIRED".equals(code)) run(secret,()->authRequired(current,code));
        }
    }

    private void authRequired(ComputerStore.Computer computer,String code) {
        if(computer!=null) {
            purgeComputer(computer);
            store.remove(computer);
        }
        showComputers();
        new AlertDialog.Builder(this).setTitle("DEVICE_REVOKED".equals(code)?t("Access revoked for this device","此设备的访问已撤销"):t("Pairing required","需要重新配对"))
            .setMessage(t("Open Mobile connection on your computer, refresh the QR code, and scan again.","在电脑上打开「手机连接」，刷新二维码后重新扫码。"))
            .setNegativeButton(t("Switch computers","切换电脑"),null).setPositiveButton(t("Scan again","重新扫码"),(dialog,which)->scan()).show();
    }

    private void external(Uri url) {
        if (!"https".equals(url.getScheme()) && !"http".equals(url.getScheme())) return;
        try { startActivity(new Intent(Intent.ACTION_VIEW,url)); }
        catch (ActivityNotFoundException error) { showError(t("No browser available","找不到浏览器")); }
    }

    private boolean validMicrophone(WebView owner,PermissionRequest request) {
        if (owner==null || owner!=web || current==null || request.getOrigin()==null || owner.getUrl()==null) return false;
        String active=current.activeUrl;
        return active!=null && active.startsWith("https://") && UrlPolicy.sameOrigin(active,request.getOrigin().toString()) &&
            UrlPolicy.sameOrigin(active,owner.getUrl()) && "/".equals(Uri.parse(owner.getUrl()).getPath());
    }

    private void clearMicrophone() {
        microphone=null;
        microphoneView=null;
        if (microphoneDialog!=null) { microphoneDialog.dismiss(); microphoneDialog=null; }
    }

    private void finishMicrophone(boolean allow) {
        PermissionRequest request=microphone;
        WebView owner=microphoneView;
        clearMicrophone();
        if (request==null) return;
        if (!allow || !foreground || !validMicrophone(owner,request) ||
            checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)!=PackageManager.PERMISSION_GRANTED) {
            request.deny();
            return;
        }
        allowedMicrophoneOrigin=current.activeUrl;
        request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
    }

    private void resetMicrophone() {
        allowedMicrophoneOrigin=null;
        finishMicrophone(false);
    }

    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] results) {
        super.onRequestPermissionsResult(code,permissions,results);
        if (code!=MICROPHONE) return;
        awaitingMicrophone=false;
        boolean granted=results.length==1 && results[0]==PackageManager.PERMISSION_GRANTED;
        if (!granted || foreground) finishMicrophone(granted);
    }

    private void disposeWeb() {
        resetMicrophone();
        if (upload!=null) { upload.onReceiveValue(null); upload=null; }
        if (web==null) return;
        WebView previous=web;
        web=null;
        bridgeKey=null;
        previous.removeJavascriptInterface("StarportAndroidBridge");
        previous.stopLoading();
        if (previous.getParent() instanceof ViewGroup) ((ViewGroup)previous.getParent()).removeView(previous);
        previous.destroy();
    }

    private void scan() { startActivityForResult(new Intent(this,QrScannerActivity.class),SCAN); }

    @Override protected void onActivityResult(int requestCode,int resultCode,Intent data) {
        super.onActivityResult(requestCode,resultCode,data);
        if (requestCode==UPLOAD && upload!=null) {
            ValueCallback<Uri[]> callback=upload;
            upload=null;
            callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode,data));
        } else if (requestCode==SCAN && resultCode==RESULT_OK && data!=null) {
            if (data.getBooleanExtra("manual",false)) showManual();
            else if (data.getStringExtra("link")!=null) pairLink(data.getStringExtra("link"));
        }
    }

    @Override public void onBackPressed() {
        if (web==null) {
            if (connecting) showComputers(); else super.onBackPressed();
            return;
        }
        WebView active=web;
        active.evaluateJavascript("(()=>{const dialogs=document.querySelectorAll('dialog[open]');"+
                "if(dialogs.length){dialogs[dialogs.length-1].close();return true;}"+
                "const drawers=document.querySelectorAll('#sidebar.open,#features.open');"+
                "drawers.forEach(x=>x.classList.remove('open'));return !!drawers.length})()",handled->{
            if (web!=active || "true".equals(handled)) return;
            if (active.canGoBack()) active.goBack(); else showComputers();
        });
    }

    private void showError(String message) {
        Toast.makeText(this,message==null?t("Could not connect","暂时无法连接"):message,Toast.LENGTH_LONG).show();
    }
}
