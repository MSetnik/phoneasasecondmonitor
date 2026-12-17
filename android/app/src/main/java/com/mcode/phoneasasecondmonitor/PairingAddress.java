package com.mcode.phoneasasecondmonitor;

import java.net.URI;
import java.net.URISyntaxException;

/** The desktop hosts advertise a numeric IPv4 address, an explicit port and an 8-digit fragment. */
final class PairingAddress {
    static URI fromScan(String value) {
        return parse(value, true);
    }

    static URI fromInput(String value) {
        return parse(value, false);
    }

    private static URI parse(String value, boolean scanned) {
        if (value == null) return null;
        String address = value.trim();
        if (!scanned && !address.contains("://")) address = "http://" + address;
        try {
            URI uri = new URI(address);
            String host = uri.getHost();
            if (!"http".equalsIgnoreCase(uri.getScheme()) || host == null || !host.matches("[0-9]+(\\.[0-9]+){3}")) return null;
            for (String octet : host.split("\\.")) {
                if (octet.length() > 3 || (octet.length() > 1 && octet.startsWith("0")) || Integer.parseInt(octet) > 255) return null;
            }
            int first = Integer.parseInt(host.substring(0, host.indexOf('.')));
            if (first == 0 || first == 127 || first >= 224) return null;
            if (uri.getPort() < 1 || uri.getPort() > 65535 || uri.getRawUserInfo() != null || uri.getRawQuery() != null) return null;
            if (!uri.getRawPath().isEmpty() && !"/".equals(uri.getRawPath())) return null;
            String code = uri.getRawFragment();
            if (code == null ? scanned : !code.matches("[0-9]{8}")) return null;
            return new URI("http", null, host, uri.getPort(), "/", null, code);
        } catch (URISyntaxException invalid) {
            return null;
        }
    }

    private PairingAddress() {}
}
