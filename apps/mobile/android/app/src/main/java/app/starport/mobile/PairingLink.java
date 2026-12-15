package app.starport.mobile;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashSet;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class PairingLink {
    final String computerId;
    final String secret;
    final List<String> urls;

    private PairingLink(String computerId, String secret, List<String> urls) {
        this.computerId = computerId;
        this.secret = secret;
        this.urls = urls;
    }

    static PairingLink parse(String value) throws JSONException {
        if (value.length() > 8192) throw new IllegalArgumentException(UrlPolicy.text("Pairing link is too long", "配对链接过长"));
        URI link = URI.create(value.trim());
        String origin = UrlPolicy.originOf(link.toString());
        if (!"/mobile/pair".equals(link.getRawPath()) || link.getRawQuery() != null || link.getRawFragment() == null) {
            throw new IllegalArgumentException(UrlPolicy.text("This is not a Starport pairing link", "这不是星港配对链接"));
        }
        String fragment = link.getRawFragment();
        if (!fragment.startsWith("d=") || !fragment.substring(2).matches("[A-Za-z0-9_-]{1,4096}")) {
            throw new IllegalArgumentException(UrlPolicy.text("Invalid pairing data", "配对数据无效"));
        }
        byte[] bytes = Base64.getUrlDecoder().decode(fragment.substring(2));
        JSONObject payload = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
        String id = payload.getString("id");
        String secret = payload.getString("s");
        List<String> urls = urls(payload.getJSONArray("u"));
        if (payload.getInt("v") != 1 || !id.matches("[A-Za-z0-9-]{1,64}") ||
                !secret.matches("[A-Za-z0-9_-]{32}") || !urls.contains(origin)) {
            throw new IllegalArgumentException(UrlPolicy.text("Invalid pairing data", "配对数据无效"));
        }
        return new PairingLink(id, secret, urls);
    }

    static List<String> urls(JSONArray input) {
        LinkedHashSet<String> result = new LinkedHashSet<>();
        if (input != null) {
            for (int i = 0; i < Math.min(input.length(), 6); i++) {
                try { result.add(UrlPolicy.origin(input.optString(i,""))); }
                catch (IllegalArgumentException ignored) { /* A blocked route is never probed. */ }
            }
        }
        return new ArrayList<>(result);
    }

    static List<String> statusUrls(List<String> saved, String reached, JSONObject status) {
        LinkedHashSet<String> result = new LinkedHashSet<>();
        result.add(reached);
        result.addAll(urls(status.optJSONArray("urls")));
        result.addAll(saved);
        List<String> merged = new ArrayList<>(result);
        return new ArrayList<>(merged.subList(0,Math.min(merged.size(),6)));
    }
}
