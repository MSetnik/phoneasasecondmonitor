package com.mcode.phoneasasecondmonitor;

import static org.junit.Assert.*;
import org.junit.Test;

public class PairingAddressTest {
    @Test public void desktopQrPreservesPortAndLeadingZeroes() {
        String link = "http://192.168.1.12:49171/#00000742";
        assertEquals(link, PairingAddress.fromScan(link).toString());
        assertNotNull(PairingAddress.fromScan("http://10.8.0.2:65535/#12345678"));
        assertNull(PairingAddress.fromScan("http://10.8.0.2:65535/"));
    }

    @Test public void manualAddressCanLeaveTheCodeForTheViewer() {
        assertEquals("http://10.0.0.12:49171/", PairingAddress.fromInput(" 10.0.0.12:49171 ").toString());
        assertEquals("http://172.16.1.2:5000/#98765432", PairingAddress.fromInput("172.16.1.2:5000/#98765432").toString());
    }

    @Test public void rejectNonPairingLinks() {
        for (String input : new String[] {null, "", "https://example.org", "intent://10.0.0.2:1234",
            "http://192.168.1.2:5000/home", "192.168.1.2", "256.1.1.1:1234", "127.0.0.1:9999",
            "010.0.0.2:49152", "1.2.3.4:65536", "192.168.1.2:5000/?x", "192.168.1.2:5000/#123",
            "192.168.1.2:5000@evil.example:1234", "10.0.0.2:3/#%300123456"}) {
            assertNull(input, PairingAddress.fromInput(input));
            assertNull(input, PairingAddress.fromScan(input));
        }
    }
}
