package app.starport.mobile;

import java.net.URI;
import java.util.Locale;

final class UrlPolicy {
    private UrlPolicy() {}

    static boolean isChinese() {
        return "zh".equalsIgnoreCase(Locale.getDefault().getLanguage());
    }

    static String text(String en, String zh) {
        return isChinese() ? zh : en;
    }

    static String origin(String value) {
        URI url = URI.create(value.trim());
        String path = url.getRawPath();
        if ((path != null && !path.isEmpty() && !"/".equals(path)) ||
                url.getRawQuery() != null || url.getRawFragment() != null) {
            throw new IllegalArgumentException(text("Enter a computer address, e.g., http://192.168.1.10:3211", "请填写电脑地址，例如 http://192.168.1.10:3211"));
        }
        return originOf(url);
    }

    static String originOf(String value) { return originOf(URI.create(value)); }

    static String normalizeManualOrigin(String value) {
        String input = value.trim();
        if (input.contains("://")) return origin(input);
        URI candidate = URI.create("https://" + input);
        String host = candidate.getHost();
        if (host == null) return origin(candidate.toString());
        host = host.toLowerCase(Locale.ROOT);
        int port = candidate.getPort();
        boolean privatePort = port > 0 && port != 443 && port != 8443 && port != 10000;
        boolean useHttp = isLocal(host) && (!host.endsWith(".ts.net") || privatePort);
        return origin((useHttp ? "http://" : "https://") + input);
    }

    private static String originOf(URI url) {
        String scheme = url.getScheme();
        String host = url.getHost();
        int port = url.getPort();
        if (scheme == null || host == null || url.getRawUserInfo() != null || port == 0 || port > 65535 ||
                url.getRawAuthority().endsWith(":")) {
            throw new IllegalArgumentException(text("Invalid computer address", "电脑地址无效"));
        }
        scheme = scheme.toLowerCase(Locale.ROOT);
        host = host.toLowerCase(Locale.ROOT);
        if (!"https".equals(scheme) && !("http".equals(scheme) && isLocal(host))) {
            throw new IllegalArgumentException(text("Public addresses require HTTPS", "公网地址需要 HTTPS"));
        }
        boolean defaultPort = port == ("https".equals(scheme) ? 443 : 80);
        return scheme + "://" + host + (port < 0 || defaultPort ? "" : ":" + port);
    }

    static boolean sameOrigin(String origin, String candidate) {
        try { return origin.equals(originOf(candidate)); }
        catch (IllegalArgumentException exception) { return false; }
    }

    static boolean allowsResource(String origin, String candidate) {
        return candidate.regionMatches(true, 0, "data:", 0, 5)
            || candidate.startsWith("blob:" + origin + "/")
            || sameOrigin(origin, candidate);
    }

    static boolean isTailscale(String host) {
        if (host.endsWith(".ts.net")) return true;
        int[] ip = ipv4(host);
        return ip != null && ip[0] == 100 && ip[1] >= 64 && ip[1] <= 127;
    }

    private static boolean isLocal(String host) {
        if ("localhost".equals(host) || "127.0.0.1".equals(host) || host.endsWith(".local") || isTailscale(host)) return true;
        int[] ip = ipv4(host);
        return ip != null && (ip[0] == 10 || (ip[0] == 192 && ip[1] == 168)
                || (ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31));
    }

    private static int[] ipv4(String host) {
        String[] values = host.split("\\.", -1);
        if (values.length != 4) return null;
        int[] ip = new int[4];
        for (int i = 0; i < 4; i++) {
            if (!values[i].matches("0|[1-9][0-9]{0,2}")) return null;
            ip[i] = Integer.parseInt(values[i]);
            if (ip[i] > 255) return null;
        }
        return ip;
    }

    static int priority(String origin) {
        URI url = URI.create(origin);
        if ("https".equalsIgnoreCase(url.getScheme())) return 2;
        String host = url.getHost().toLowerCase(Locale.ROOT);
        if (isTailscale(host)) return 1;
        return isLocal(host) ? 0 : 2;
    }

    static String line(String origin) {
        if (origin == null || origin.isEmpty()) return "";
        switch (priority(origin)) {
            case 0: return "局域网";
            case 1: return "Tailscale 内网";
            default: return URI.create(origin).getHost().toLowerCase(Locale.ROOT).endsWith(".ts.net") ? "外网直连" : "HTTPS";
        }
    }

    static String line(String origin, boolean english) {
        if (!english) return line(origin);
        if (origin == null || origin.isEmpty()) return "";
        switch (priority(origin)) {
            case 0: return "Local network";
            case 1: return "Private Tailscale";
            default: return URI.create(origin).getHost().toLowerCase(Locale.ROOT).endsWith(".ts.net") ? "Direct internet" : "HTTPS";
        }
    }
}
