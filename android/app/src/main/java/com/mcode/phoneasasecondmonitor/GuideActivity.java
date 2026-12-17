package com.mcode.phoneasasecondmonitor;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Dialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.RadioGroup;
import android.widget.TextView;
import android.widget.Toast;

import com.google.android.gms.tasks.Task;
import com.google.mlkit.vision.barcode.common.Barcode;
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions;
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning;

import java.net.URI;

public final class GuideActivity extends Activity {
    private static final String SITE = "https://phoneasasecondmonitor.app";
    private Task<Barcode> pendingScan;
    private Dialog addressDialog;
    private boolean scannerUnavailable;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.guide);
        View guide = findViewById(R.id.guide);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            guide.setOnApplyWindowInsetsListener((view, insets) -> {
                var safe = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                int gutter = Math.max(0, (view.getWidth() - safe.left - safe.right - dp(600)) / 2);
                view.setPadding(safe.left + gutter, safe.top, safe.right + gutter, safe.bottom);
                return insets;
            });
        }
        if (Build.VERSION.SDK_INT >= 28) {
            findViewById(R.id.title).setAccessibilityHeading(true);
            findViewById(R.id.setup_heading).setAccessibilityHeading(true);
        }
        RadioGroup platforms = findViewById(R.id.platform);
        platforms.setOnCheckedChangeListener((group, checked) -> updateInstructions(checked == R.id.windows));
        if (state != null) platforms.check(state.getBoolean("windows") ? R.id.windows : R.id.mac);
        findViewById(R.id.scan).setOnClickListener(v -> scan());
        findViewById(R.id.manual).setOnClickListener(v -> enterAddress("", false));
        findViewById(R.id.share).setOnClickListener(v -> {
            Intent share = new Intent(Intent.ACTION_SEND).setType("text/plain")
                .putExtra(Intent.EXTRA_TEXT, SITE + "/#downloads");
            try {
                startActivity(Intent.createChooser(share, getString(R.string.share)));
            } catch (ActivityNotFoundException unavailable) { message(R.string.share_unavailable); }
        });
        findViewById(R.id.privacy).setOnClickListener(v -> openBrowser(SITE + "/privacy.html#android"));
        findViewById(R.id.help).setOnClickListener(v -> openBrowser(SITE + "/support.html#" +
            (platforms.getCheckedRadioButtonId() == R.id.windows ? "windows" : "mac")));
        if (state != null && state.containsKey("address")) {
            enterAddress(state.getString("address"), state.getBoolean("scannerUnavailable"));
            if (state.getBoolean("invalidAddress")) {
                addressDialog.findViewById(R.id.address_error).setVisibility(View.VISIBLE);
            }
        }
        Object retained = getLastNonConfigurationInstance();
        if (retained instanceof ScanSession) pendingScan = ((ScanSession) retained).task;
    }

    private void updateInstructions(boolean windows) {
        ((TextView) findViewById(R.id.install)).setText(windows ? R.string.install_windows : R.string.install_mac);
        ((TextView) findViewById(R.id.show_code)).setText(windows ? R.string.show_code_windows : R.string.show_code_mac);
    }

    private void scan() {
        if (pendingScan != null) return;
        GmsBarcodeScannerOptions options = new GmsBarcodeScannerOptions.Builder()
            .setBarcodeFormats(Barcode.FORMAT_QR_CODE).enableAutoZoom().build();
        pendingScan = GmsBarcodeScanning.getClient(this, options).startScan();
        observeScan();
    }

    private void observeScan() {
        if (pendingScan == null) return;
        pendingScan.addOnCompleteListener(this, result -> {
            if (result != pendingScan) return;
            pendingScan = null;
            if (result.isCanceled()) return;
            if (!result.isSuccessful()) {
                enterAddress("", true);
                return;
            }
            URI address = PairingAddress.fromScan(result.getResult().getRawValue());
            if (address == null) {
                new AlertDialog.Builder(this).setMessage(R.string.invalid_code)
                    .setPositiveButton(android.R.string.ok, null).show();
            } else {
                openBrowser(address.toString());
            }
        });
    }

    @Override protected void onStart() {
        super.onStart();
        observeScan();
    }

    private static final class ScanSession {
        final Task<Barcode> task;
        ScanSession(Task<Barcode> task) { this.task = task; }
    }

    @Override public Object onRetainNonConfigurationInstance() {
        return pendingScan == null ? null : new ScanSession(pendingScan);
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        RadioGroup platforms = findViewById(R.id.platform);
        state.putBoolean("windows", platforms.getCheckedRadioButtonId() == R.id.windows);
        if (addressDialog != null) {
            EditText input = addressDialog.findViewById(R.id.address);
            state.putString("address", input.getText().toString());
            state.putBoolean("scannerUnavailable", scannerUnavailable);
            state.putBoolean("invalidAddress", addressDialog.findViewById(R.id.address_error).isShown());
        }
    }

    private void enterAddress(String initial, boolean unavailable) {
        if (addressDialog != null) return;
        Dialog dialog = new Dialog(this, R.style.AddressDialog);
        addressDialog = dialog;
        scannerUnavailable = unavailable;
        dialog.setTitle(R.string.manual_title);
        dialog.setContentView(R.layout.address_dialog);
        if (unavailable) {
            TextView instructions = dialog.findViewById(R.id.address_instructions);
            instructions.setText(R.string.scanner_unavailable);
        }

        EditText input = dialog.findViewById(R.id.address);
        View error = dialog.findViewById(R.id.address_error);
        Button open = dialog.findViewById(R.id.open_display);
        input.setText(initial);
        input.setSelection(input.length());
        input.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {
                error.setVisibility(View.GONE);
            }
            @Override public void afterTextChanged(Editable s) {}
        });
        open.setOnClickListener(v -> {
            URI address = PairingAddress.fromInput(input.getText().toString());
            if (address == null) {
                input.requestFocus();
                error.setVisibility(View.VISIBLE);
            } else if (openBrowser(address.toString())) {
                dialog.dismiss();
            }
        });
        input.setOnEditorActionListener((v, action, event) -> {
            if (event != null && event.getKeyCode() == KeyEvent.KEYCODE_ENTER) {
                if (event.getAction() == KeyEvent.ACTION_UP) open.performClick();
                return true;
            }
            return action == EditorInfo.IME_ACTION_GO && open.performClick();
        });
        dialog.findViewById(R.id.cancel_address).setOnClickListener(v -> dialog.cancel());
        dialog.setOnDismissListener(d -> addressDialog = null);
        dialog.setCanceledOnTouchOutside(true);
        int width = Math.min(420, getResources().getConfiguration().screenWidthDp - 32);
        dialog.getWindow().setLayout(dp(width), WindowManager.LayoutParams.WRAP_CONTENT);
        input.requestFocus();
        dialog.show();
    }

    @Override protected void onDestroy() {
        if (addressDialog != null) addressDialog.dismiss();
        super.onDestroy();
    }

    private boolean openBrowser(String url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE));
            return true;
        } catch (ActivityNotFoundException unavailable) {
            message(R.string.browser_unavailable);
            return false;
        }
    }

    private void message(int text) { Toast.makeText(this, text, Toast.LENGTH_LONG).show(); }
    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
}
