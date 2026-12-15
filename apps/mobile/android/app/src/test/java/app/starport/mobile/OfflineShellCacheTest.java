package app.starport.mobile;

import static org.junit.Assert.*;
import java.io.File;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.HashSet;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class OfflineShellCacheTest {
    @Rule public TemporaryFolder temporary=new TemporaryFolder();
    private final String origin="https://starport.example";

    @Test public void workbenchCanStageEveryScriptAndStylesheetForOfflineStartup() throws Exception {
        File root = new File(".").getCanonicalFile();
        while (root != null && !new File(root, "src/server.mjs").isFile()) root = root.getParentFile();
        assertNotNull("Could not locate the workbench source", root);
        File publicDir = new File(root, "public");
        byte[] page = Files.readAllBytes(new File(publicDir, "index.html").toPath());
        String html = new String(page, StandardCharsets.UTF_8);
        Set<String> dependencies = new HashSet<>();
        // The server stamps local script and stylesheet URLs before it serves this page.
        html=html.replaceAll("((?:src|href)=\"/[^\"]+\\.(?:js|mjs|css))\"", "$1?v=offline-test\"");
        Matcher tags = Pattern.compile("<(script|link)\\b[^>]*>", Pattern.CASE_INSENSITIVE).matcher(html);
        while (tags.find()) {
            String tag = tags.group();
            boolean script = tags.group(1).equalsIgnoreCase("script");
            if (!script && !tag.matches("(?is).*\\brel=[\"']stylesheet[\"'].*")) continue;
            Matcher attr = Pattern.compile("\\b" + (script ? "src" : "href") + "=[\"']([^\"']+)[\"']", Pattern.CASE_INSENSITIVE).matcher(tag);
            if (!attr.find()) continue;
            String url = URI.create(origin + "/").resolve(attr.group(1)).toString();
            assertTrue(url, OfflineShellCache.eligible(origin, url, "GET"));
            assertTrue(url, OfflineShellCache.cacheFirst(url));
            dependencies.add(url);
        }
        assertTrue(dependencies.stream().anyMatch(url -> URI.create(url).getPath().equals("/mention-syntax.js")));
        OfflineShellCache cache = new OfflineShellCache(temporary.getRoot());
        assertTrue(dependencies.stream().anyMatch(url -> URI.create(url).getPath().equals("/workbench-drafts.js")));
        OfflineShellCache.Entry shell = new OfflineShellCache.Entry("text/html", "", html.getBytes(StandardCharsets.UTF_8), 1);
        assertEquals(dependencies, new HashSet<>(cache.missing("pc", origin, shell)));
    }

    @Test public void isolatesComputersAndVersionsAndRejectsStaleWritesAfterClear() {
        OfflineShellCache cache=new OfflineShellCache(temporary.getRoot());
        String js=origin+"/app.js?v=3";
        OfflineShellCache.Entry entry=new OfflineShellCache.Entry("text/javascript; charset=utf-8","",new byte[]{1,2},100);
        cache.write("pc1",0,origin,js,200,entry);
        cache.write("pc2",0,origin,js,200,entry);
        assertArrayEquals(entry.body,cache.read("pc1",origin,js).body);
        assertNull(cache.read("pc1",origin,origin+"/app.js?v=2"));
        cache.clear("pc1");
        assertFalse(new File(temporary.getRoot(),"workbench-shell/pc1").exists());
        cache.write("pc1",0,origin,js,200,entry);
        assertNull(cache.read("pc1",origin,js));
        assertNotNull(cache.read("pc2",origin,js));
    }

    @Test public void permitsOnlySameOriginGetShellAndStaticSuccesses() {
        OfflineShellCache cache=new OfflineShellCache(temporary.getRoot());
        for(String path:new String[]{"/api/events","/api/fake.js","/../script.js","/%2e%2e/script.js","/x%2fscript.js","/untrusted.html"}) {
            assertFalse(path,OfflineShellCache.eligible(origin,origin+path,"GET"));
        }
        assertFalse(OfflineShellCache.eligible(origin,"https://other.example/icon.svg","GET"));
        assertFalse(OfflineShellCache.eligible(origin,origin+"/app.js","HEAD"));
        assertTrue(OfflineShellCache.eligible(origin,origin+"/","GET"));
        assertTrue(OfflineShellCache.cacheFirst(origin+"/assets/star-sea.webp"));
        assertTrue(OfflineShellCache.cacheFirst(origin+"/app.js?v=3"));
        assertFalse(OfflineShellCache.cacheFirst(origin+"/app.js"));
        OfflineShellCache.Entry html=new OfflineShellCache.Entry("text/html; charset=utf-8","default-src 'self'",new byte[]{1},100);
        cache.write("pc",0,origin,origin+"/",401,html);
        cache.write("pc",0,origin,origin+"/app.js",200,html);
        assertNull(cache.read("pc",origin,origin+"/"));
        assertNull(cache.read("pc",origin,origin+"/app.js"));
        cache.write("pc",0,origin,origin+"/",200,html);
        assertEquals(html.csp,cache.read("pc",origin,origin+"/").csp);
    }

    @Test public void retainsThePreviousShellUntilItsReplacementCanBootOffline() {
        OfflineShellCache cache=new OfflineShellCache(temporary.getRoot());
        OfflineShellCache.Entry old=new OfflineShellCache.Entry("text/html","",new byte[]{1},100);
        String script=origin+"/app.js?v=4";
        OfflineShellCache.Entry next=new OfflineShellCache.Entry("text/html","",
            "<script src=\"/app.js?v=4\"></script>".getBytes(java.nio.charset.StandardCharsets.UTF_8),200);
        cache.write("pc",0,origin,origin+"/",200,old);
        cache.write("pc",0,origin,origin+"/",200,next);
        assertArrayEquals(old.body,cache.read("pc",origin,origin+"/").body);
        assertEquals(java.util.Collections.singletonList(script),cache.missing("pc",origin,next));
        cache.write("pc",0,origin,script,200,new OfflineShellCache.Entry("text/javascript","",new byte[]{2},200));
        assertArrayEquals(next.body,cache.read("pc",origin,origin+"/").body);
    }

    @Test public void keepsTheLogoForOfflineUseAndRefreshesItFromTheNetwork() {
        OfflineShellCache cache=new OfflineShellCache(temporary.getRoot());
        String url=origin+"/icon.svg";
        assertFalse(OfflineShellCache.cacheFirst(url));
        assertFalse(OfflineShellCache.cacheFirst(url+"?v=old"));
        OfflineShellCache.Entry old=new OfflineShellCache.Entry("image/svg+xml","",new byte[]{1},100);
        OfflineShellCache.Entry updated=new OfflineShellCache.Entry("image/svg+xml","",new byte[]{2},200);
        cache.write("pc",0,origin,url,200,old);
        assertArrayEquals(old.body,cache.read("pc",origin,url).body);
        cache.write("pc",0,origin,url,200,updated);
        assertArrayEquals(updated.body,cache.read("pc",origin,url).body);
    }
}
