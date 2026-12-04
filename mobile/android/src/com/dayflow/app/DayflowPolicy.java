package com.dayflow.app;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;

final class DayflowPolicy {
    static final int MAX_EXPORT_BYTES = 10 * 1024 * 1024;
    static final int MAX_SYNC_BYTES = 2 * 1024 * 1024;

    private DayflowPolicy() {}

    static boolean isAssetOrigin(String scheme, String host, int port, String userInfo) {
        return "https".equals(scheme) && "appassets.local".equals(host)
            && (port == -1 || port == 443) && userInfo == null;
    }

    static String exportMime(String filename) {
        if (filename == null || filename.isEmpty() || filename.length() > 120
                || filename.startsWith(".") || !filename.equals(filename.trim())) return null;
        for (int i = 0; i < filename.length(); i++) {
            char c = filename.charAt(i);
            if (Character.isISOControl(c) || "\\/:*?\"<>|".indexOf(c) >= 0) return null;
        }
        String lower = filename.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".ics")) return "text/calendar";
        return null;
    }

    static int decodedExportLength(String encoded) {
        if (encoded == null || encoded.length() == 0 || encoded.length() % 4 != 0
                || encoded.length() > ((MAX_EXPORT_BYTES + 2) / 3) * 4) return -1;
        int last = encoded.length() - 1;
        int padding = encoded.charAt(last) != '=' ? 0 : (encoded.charAt(last - 1) == '=' ? 2 : 1);
        int length = encoded.length() / 4 * 3 - padding;
        return length <= MAX_EXPORT_BYTES ? length : -1;
    }

    static URI localSyncEndpoint(String address, String method) throws URISyntaxException {
        if (address == null || address.length() > 256) return null;
        URI uri = new URI(address);
        int port = uri.getPort();
        if (!"http".equals(uri.getScheme()) || uri.getUserInfo() != null || uri.getRawQuery() != null
                || uri.getRawFragment() != null || port == 0 || port > 65535 || !isLocalHost(uri.getHost())) return null;
        String path = uri.getRawPath();
        boolean allowed;
        switch (path == null ? "" : path) {
            case "/api/health":
            case "/api/auth/me":
                allowed = "GET".equals(method);
                break;
            case "/api/auth/register":
            case "/api/auth/login":
            case "/api/auth/logout":
                allowed = "POST".equals(method);
                break;
            case "/api/sync":
                allowed = "GET".equals(method) || "PUT".equals(method);
                break;
            default:
                allowed = false;
        }
        if (!allowed) return null;
        if ("localhost".equals(uri.getHost())) {
            return new URI("http", null, "127.0.0.1", port, path, null, null);
        }
        return uri;
    }

    private static boolean isLocalHost(String host) {
        if ("localhost".equals(host) || "[::1]".equals(host)) return true;
        if (host == null || !host.matches("(?:[0-9]{1,3}\\.){3}[0-9]{1,3}")) return false;
        String[] parts = host.split("\\.");
        for (String part : parts) {
            if ((part.length() > 1 && part.startsWith("0")) || Integer.parseInt(part) > 255) return false;
        }
        int first = Integer.parseInt(parts[0]);
        int second = Integer.parseInt(parts[1]);
        return first == 10 || first == 127 || (first == 172 && second >= 16 && second <= 31)
            || (first == 192 && second == 168);
    }
}
