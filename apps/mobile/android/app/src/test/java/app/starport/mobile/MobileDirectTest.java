package app.starport.mobile;

import static org.junit.Assert.*;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Base64;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

public class MobileDirectTest {
    @Test public void distinguishesFunnelFromPrivateRoutesAndNormalizesManualOrigins() {
        String funnel = "https://pc.example.ts.net:8443";
        assertEquals(2, UrlPolicy.priority(funnel));
        assertEquals("外网直连", UrlPolicy.line(funnel));
        assertEquals("外网直连", UrlPolicy.line("https://pc.example.ts.net"));
        assertEquals(1, UrlPolicy.priority("http://100.100.20.1:3211"));
        assertEquals("Tailscale 内网", UrlPolicy.line("http://pc.example.ts.net:3211"));
        assertEquals(0, UrlPolicy.priority("http://192.168.1.10:3211"));
        assertEquals("局域网", UrlPolicy.line("http://pc.local:3211"));
        assertEquals("HTTPS", UrlPolicy.line("https://example.com"));
        assertEquals(funnel, UrlPolicy.normalizeManualOrigin(" PC.EXAMPLE.TS.NET:8443/ "));
        assertEquals("https://pc.example.ts.net", UrlPolicy.normalizeManualOrigin("pc.example.ts.net"));
        assertEquals("https://pc.example.ts.net:10000", UrlPolicy.normalizeManualOrigin("pc.example.ts.net:10000"));
        assertEquals("http://pc.example.ts.net:3211", UrlPolicy.normalizeManualOrigin("pc.example.ts.net:3211"));
        assertEquals("https://starport.example:3211", UrlPolicy.normalizeManualOrigin("starport.example:3211"));
        assertEquals("http://192.168.1.10:3211", UrlPolicy.normalizeManualOrigin("192.168.1.10:3211"));
        assertEquals("http://100.64.1.10:3211", UrlPolicy.normalizeManualOrigin("100.64.1.10:3211"));
        assertEquals("http://localhost:3211", UrlPolicy.normalizeManualOrigin("localhost:3211"));
        assertEquals("http://pc.local:3211", UrlPolicy.normalizeManualOrigin("pc.local:3211"));
        assertThrows(IllegalArgumentException.class, () -> UrlPolicy.normalizeManualOrigin("user@pc.example.ts.net"));
        assertThrows(IllegalArgumentException.class, () -> UrlPolicy.normalizeManualOrigin("pc.example.ts.net/path"));
    }

    @Test public void allowsPrivateLanTailscaleAndPublicHttps() {
        for (String host : Arrays.asList("10.0.2.2","10.255.0.1","172.16.0.1","172.31.255.9","192.168.1.10",
            "100.64.0.1","100.127.255.255","127.0.0.1","localhost","mymac.local","mymac.home.ts.net")) {
            assertEquals("http://"+host+":3211",UrlPolicy.origin("http://"+host+":3211/"));
        }
        assertEquals("https://host.example",UrlPolicy.origin("https://HOST.EXAMPLE:443"));
        assertTrue(UrlPolicy.sameOrigin("https://host.example","https://host.example/api/chats"));
        assertFalse(UrlPolicy.sameOrigin("http://localhost:3211","http://localhost:3212/"));
        for (String invalid : Arrays.asList("http://example.com","http://100.128.0.1","http://172.32.0.1",
            "http://012.0.0.1","http://localhost:0","http://127.0.0.1:65536","http://127.1",
            "http://localhost@evil.example","http://evil.example#localhost","https://host.example/path",
            "https://u:p@host.example","https://host.example?x","javascript:alert(1)")) {
            assertThrows(invalid,IllegalArgumentException.class,()->UrlPolicy.origin(invalid));
        }
    }

    @Test public void allowsInlineAndSameOriginWorkbenchResources() {
        String origin="https://starport.example:8443";
        for (String resource : Arrays.asList(origin+"/latex/doc.pdf", origin+"/world/avatar.vrm",
                "data:application/pdf;base64,JVBERg==", "data:image/svg+xml,<svg/>", "blob:"+origin+"/pdf")) {
            assertTrue(resource,UrlPolicy.allowsResource(origin,resource));
        }
        for (String resource : Arrays.asList("https://starport.example/other-port", origin+"@evil.example/file",
                "blob:https://starport.example/other-port", "blob:https://starport.example.evil.example/pdf",
                "blob:"+origin+"@evil.example/pdf", "blob:"+origin, "blob:null/id",
                "file:///private.pdf", "content://starport.example/file", "javascript:alert(1)", "about:blank")) {
            assertFalse(resource,UrlPolicy.allowsResource(origin,resource));
        }
    }

    @Test public void parsesPairFragmentAndFiltersUnusableOrigins() throws Exception {
        String origin="http://192.168.1.10:3211";
        JSONObject data=new JSONObject().put("v",1).put("id","computer-1").put("n","星港")
            .put("s","0123456789abcdefghijklmnopqrstuv")
            .put("u",new JSONArray(Arrays.asList(origin,"http://unsafe.example","https://starport.example")));
        String encoded=Base64.getUrlEncoder().withoutPadding().encodeToString(data.toString().getBytes(StandardCharsets.UTF_8));
        PairingLink pairing=PairingLink.parse(origin+"/mobile/pair#d="+encoded);
        assertEquals("computer-1",pairing.computerId);
        assertEquals(data.getString("s"),pairing.secret);
        assertEquals(Arrays.asList(origin,"https://starport.example"),pairing.urls);
        assertThrows(IllegalArgumentException.class,()->PairingLink.parse("https://different.example/mobile/pair#d="+encoded));
        assertThrows(IllegalArgumentException.class,()->PairingLink.parse(origin+"/other#d="+encoded));
    }

    @Test public void computerPreferencesRoundTrip() throws Exception {
        String token="sp_dev_"+"x".repeat(43);
        ComputerStore.Computer before=new ComputerStore.Computer("pc-1","电脑","家里",
            Arrays.asList("http://127.0.0.1:4090","https://example.com"),"https://example.com","device",token,1234);
        ComputerStore.Computer after=ComputerStore.Computer.decode(new JSONObject(before.encode().toString()));
        assertEquals("pc-1",after.computerId);
        assertEquals("电脑",after.computerName);
        assertEquals("家里",after.label());
        assertEquals(before.urls,after.urls);
        assertEquals(before.activeUrl,after.activeUrl);
        assertEquals(before.deviceId,after.deviceId);
        assertEquals(token,after.deviceToken);
        assertEquals(1234,after.lastUsedAt);
    }
}
