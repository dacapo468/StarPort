package app.starport.mobile;

import android.content.SharedPreferences;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.lang.reflect.Proxy;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import org.json.JSONObject;

public final class MobileNativeIntegration {
    public static void main(String[] args) throws Exception {
        BufferedReader input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        PairingLink link = PairingLink.parse(input.readLine());
        try (EndpointProber prober = new EndpointProber()) {
            EndpointProber.Endpoint endpoint = prober.find(link.urls, link.computerId, null);
            require("starport-mobile".equals(endpoint.status.getString("app")), "ping app identifier");

            JSONObject body = new JSONObject().put("secret", link.secret)
                .put("deviceName", "Isolated Java client").put("platform", "Android");
            JSONObject pair = EndpointProber.request(endpoint.origin, "POST", "pair", null, body).data;
            require(link.computerId.equals(pair.getString("computerId")), "pair computer ID");
            String deviceId = pair.getString("deviceId");
            String token = pair.getString("deviceToken");
            require(token.matches("sp_dev_[A-Za-z0-9_-]{43}"), "device token format");

            JSONObject status = prober.find(link.urls, link.computerId, token).status;
            require(status.getBoolean("online") && deviceId.equals(status.getString("deviceId")), "status probe");
            EndpointProber.Reply session = EndpointProber.request(endpoint.origin, "POST", "session", token, new JSONObject());
            require(deviceId.equals(session.data.getString("deviceId")), "session device ID");
            String cookie = "starport_device=" + token;
            require(session.cookie != null && session.cookie.startsWith(cookie + ";") &&
                session.cookie.contains("HttpOnly") && session.cookie.contains("SameSite=Lax"), "session cookie attributes");
            checkCookie(endpoint.origin, cookie, 200);

            SharedPreferences prefs = prefs();
            ComputerStore store = new ComputerStore(prefs);
            ComputerStore.Computer saved = ComputerStore.Computer.paired(pair, endpoint.origin, link.urls);
            store.save(saved, true);
            System.out.println(deviceId);
            String newRoute = input.readLine();
            require(!saved.urls.contains(newRoute), "new route was not on the original QR");
            store.syncUrls(saved, prober.find(saved.urls, saved.computerId, saved.deviceToken));
            ComputerStore.Computer restored = new ComputerStore(prefs).all().get(0);
            require(restored.urls.contains(newRoute) && restored.urls.contains(endpoint.origin), "persisted both announced and original routes");
            require(restored.deviceToken.equals(token) && restored.activeUrl.equals(endpoint.origin), "kept existing credentials and active route");
            System.out.println("synced");
            require("revoked".equals(input.readLine()), "desktop revocation acknowledged");
            checkCookie(endpoint.origin, cookie, 401);
            try {
                prober.find(link.urls, link.computerId, token);
                throw new AssertionError("revoked token accepted");
            } catch (EndpointProber.Failure failure) {
                require("DEVICE_REVOKED".equals(failure.code), "Java prober revocation code");
            }
        }
    }

    private static SharedPreferences prefs() {
        Map<String,String> values = new HashMap<>();
        SharedPreferences.Editor editor = (SharedPreferences.Editor) Proxy.newProxyInstance(
            SharedPreferences.Editor.class.getClassLoader(), new Class<?>[]{SharedPreferences.Editor.class}, (proxy,method,args) -> {
                if (method.getName().equals("apply")) return null;
                if (!method.getName().equals("putString")) throw new UnsupportedOperationException(method.getName());
                values.put((String)args[0], (String)args[1]);
                return proxy;
            });
        return (SharedPreferences) Proxy.newProxyInstance(SharedPreferences.class.getClassLoader(),
            new Class<?>[]{SharedPreferences.class}, (proxy,method,args) -> {
                if (method.getName().equals("edit")) return editor;
                if (method.getName().equals("getString")) return values.getOrDefault(args[0], (String)args[1]);
                throw new UnsupportedOperationException(method.getName());
            });
    }

    private static void checkCookie(String origin, String cookie, int expected) throws Exception {
        HttpURLConnection request = (HttpURLConnection) new URL(origin + "/api/mobile/status-probe").openConnection();
        try {
            request.setInstanceFollowRedirects(false);
            request.setConnectTimeout(2000);
            request.setReadTimeout(2000);
            request.setRequestProperty("Cookie", cookie);
            require(request.getResponseCode() == expected, "cookie-only status " + expected);
        } finally {
            request.disconnect();
        }
    }

    private static void require(boolean condition, String description) {
        if (!condition) throw new AssertionError(description);
    }
}
