package app.starport.mobile;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorCompletionService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

final class EndpointProber implements AutoCloseable {
    static final class Failure extends IOException {
        final String code;
        Failure(String message,String code) { super(message); this.code=code; }
    }

    static final class Reply {
        final JSONObject data;
        final String cookie;
        Reply(JSONObject data,String cookie) { this.data=data; this.cookie=cookie; }
    }

    static final class Endpoint {
        final String origin;
        final JSONObject status;
        Endpoint(String origin,JSONObject status) { this.origin=origin; this.status=status; }
    }

    private final ExecutorService probes = Executors.newFixedThreadPool(12);

    Endpoint find(List<String> origins, String computerId, String token) throws Exception {
        return find(origins,computerId,token,null);
    }

    Endpoint find(List<String> origins, String computerId, String token,String preferred) throws Exception {
        ExecutorCompletionService<Endpoint> queue = new ExecutorCompletionService<>(probes);
        List<Future<Endpoint>> pending = new ArrayList<>();
        for (String origin : origins) {
            pending.add(queue.submit(() -> {
                JSONObject status=request(origin,"GET",token==null?"ping":"status-probe",token,null).data;
                if ((token==null&&!"starport-mobile".equals(status.optString("app"))) ||
                    (token!=null&&!status.optBoolean("online")) ||
                    (computerId!=null&&!computerId.equals(status.optString("computerId")))) {
                    throw new IOException(UrlPolicy.text("This address does not belong to this Starport computer", "地址不属于这台星港电脑"));
                }
                return new Endpoint(origin,status);
            }));
        }

        Endpoint best = null;
        Exception rejected = null;
        long limit = System.nanoTime()+TimeUnit.SECONDS.toNanos(10);
        try {
            for (int i=0;i<pending.size();i++) {
                Future<Endpoint> done = queue.poll(Math.max(0,limit-System.nanoTime()),TimeUnit.NANOSECONDS);
                if (done == null) break;
                try {
                    Endpoint candidate = done.get();
                    if (best == null) limit = Math.min(limit,System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(preferred==null?200:1500));
                    if (candidate.origin.equals(preferred)) return candidate;
                    if (best == null || UrlPolicy.priority(candidate.origin) < UrlPolicy.priority(best.origin)) best=candidate;
                    if (preferred==null&&UrlPolicy.priority(best.origin)==0) break;
                } catch (java.util.concurrent.ExecutionException error) {
                    if (error.getCause() instanceof Failure) {
                        Failure response=(Failure)error.getCause();
                        if ("DEVICE_REVOKED".equals(response.code) || rejected == null) rejected=response;
                    }
                }
            }
        } finally {
            for (Future<Endpoint> future : pending) future.cancel(true);
        }
        if (best != null) return best;
        if (rejected != null) throw rejected;
        throw new IOException(UrlPolicy.text("Could not connect to this computer", "暂时无法连接这台电脑"));
    }

    static Reply request(String origin,String method,String route,String token,JSONObject body) throws Exception {
        String target = UrlPolicy.origin(origin);
        HttpURLConnection http = (HttpURLConnection)new URL(target+"/api/mobile/"+route).openConnection();
        try {
            http.setInstanceFollowRedirects(false);
            http.setUseCaches(false);
            http.setRequestMethod(method);
            boolean https = target.startsWith("https://");
            http.setConnectTimeout(https ? 6000 : 1800);
            http.setReadTimeout(https ? 8000 : 2500);
            http.setRequestProperty("Accept","application/json");
            if (token != null) http.setRequestProperty("X-Starport-Device",token);
            if (body != null) {
                http.setDoOutput(true);
                http.setRequestProperty("Content-Type","application/json");
                byte[] value=body.toString().getBytes(StandardCharsets.UTF_8);
                http.setFixedLengthStreamingMode(value.length);
                try (java.io.OutputStream output=http.getOutputStream()) { output.write(value); }
            }
            int code=http.getResponseCode();
            if (code>=300 && code<400) throw new IOException(UrlPolicy.text("The computer address returned a redirect", "电脑地址返回了重定向"));
            try (InputStream input=code<400 ? http.getInputStream() : http.getErrorStream()) {
                if (input == null) throw new IOException(UrlPolicy.text("Unexpected computer response ("+code+")", "电脑响应异常 ("+code+")"));
                ByteArrayOutputStream output=new ByteArrayOutputStream();
                byte[] buffer=new byte[4096];
                for (int count;(count=input.read(buffer))!=-1;) {
                    if (output.size()+count>65536) throw new IOException(UrlPolicy.text("Computer response is too large", "电脑响应过大"));
                    output.write(buffer,0,count);
                }
                JSONObject data=new JSONObject(new String(output.toByteArray(),StandardCharsets.UTF_8));
                if (code>=400) {
                    String errCode=data.optString("code");
                    String msg=localizedError(errCode,data.optString("error",UrlPolicy.text("Connection failed","连接失败")));
                    throw new Failure(msg,errCode);
                }
                return new Reply(data,http.getHeaderField("Set-Cookie"));
            }
        } finally {
            http.disconnect();
        }
    }

    private static String localizedError(String code, String fallback) {
        if (UrlPolicy.isChinese()) return fallback;
        if (code != null) {
            switch (code) {
                case "PAIR_INVALID": return "Incorrect pairing code.";
                case "PAIR_EXPIRED": return "This pairing code has expired or was already used. Refresh it on your computer.";
                case "PAIR_LOCKED": return "Too many attempts. Refresh the pairing code on your computer.";
                case "PAIR_RATE_LIMIT": return "Too many attempts. Wait a minute, then try again.";
                case "DEVICE_REVOKED": return "Access revoked for this device.";
                case "DEVICE_AUTH_REQUIRED": return "Pairing required.";
                default: break;
            }
        }
        if ("手机连接已关闭".equals(fallback)) return "Mobile connection is turned off.";
        if ("配对数据无效".equals(fallback)) return "Invalid pairing data.";
        if ("手机连接已断开".equals(fallback)) return "Mobile connection was disconnected.";
        if ("请求需要设备令牌".equals(fallback)) return "Device authorization required.";
        if ("此操作仅限电脑端".equals(fallback)) return "This action is only available on your computer.";
        return fallback;
    }

    @Override public void close() { probes.shutdownNow(); }
}
