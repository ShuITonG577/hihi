package com.dayflow.app;

public final class AndroidPolicyCheck {
    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) throws Exception {
        check(DayflowPolicy.isAssetOrigin("https", "appassets.local", -1, null), "App assets blocked");
        check(!DayflowPolicy.isAssetOrigin("http", "appassets.local", -1, null), "Cleartext asset origin accepted");
        check(!DayflowPolicy.isAssetOrigin("https", "other.example", 443, null), "Other HTTPS origin accepted");
        check(!DayflowPolicy.isAssetOrigin("https", "appassets.local", 8443, null), "Extra asset port accepted");
        for (String host : new String[] { "localhost", "127.0.0.1", "[::1]", "10.1.2.3", "172.16.1.2", "192.168.1.2" }) {
            check(DayflowPolicy.localSyncEndpoint("http://" + host + ":8787/api/sync", "PUT") != null, host);
        }
        for (String address : new String[] {
            "http://example.invalid/api/health", "http://192.0.2.1/api/health", "https://127.0.0.1/api/health",
            "http://localhost/home", "http://localhost/api/health?test=1", "http://person@127.0.0.1/api/health",
            "http://172.32.0.1/api/health", "http://localhost:65536/api/health"
        }) {
            check(DayflowPolicy.localSyncEndpoint(address, "GET") == null, address);
        }
        for (String name : new String[] { "../x.json", ".hidden.ics", "x.exe", "folder/x.json", "x\t.ics" }) {
            check(DayflowPolicy.exportMime(name) == null, name);
        }
        check("text/calendar".equals(DayflowPolicy.exportMime("日程.ICS")), "ICS mime");
        check("application/json".equals(DayflowPolicy.exportMime("备份.json")), "JSON mime");
        String limit = java.util.Base64.getEncoder().encodeToString(new byte[DayflowPolicy.MAX_EXPORT_BYTES]);
        String over = java.util.Base64.getEncoder().encodeToString(new byte[DayflowPolicy.MAX_EXPORT_BYTES + 1]);
        check(DayflowPolicy.decodedExportLength(limit) == DayflowPolicy.MAX_EXPORT_BYTES, "Exact 10 MiB");
        check(DayflowPolicy.decodedExportLength(over) == -1, "Export limit exceeded");
        System.out.println("PASS Android asset origin, local sync routes and export policy");
    }
}
