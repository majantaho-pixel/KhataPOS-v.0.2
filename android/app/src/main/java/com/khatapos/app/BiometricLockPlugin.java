package com.khatapos.app;

import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.concurrent.Executor;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

@CapacitorPlugin(name = "BiometricLock")
public class BiometricLockPlugin extends Plugin {

    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "khatapos_biometric_master_key_v1";

    @Nullable
    private SecretKey getOrCreateKeystoreSecretKey(boolean forceRecreate) throws Exception {
        KeyStore keyStore = KeyStore.getInstance(ANDROID_KEYSTORE);
        keyStore.load(null);

        if (forceRecreate && keyStore.containsAlias(KEY_ALIAS)) {
            keyStore.deleteEntry(KEY_ALIAS);
        }

        if (!keyStore.containsAlias(KEY_ALIAS)) {
            KeyGenerator keyGenerator = KeyGenerator.getInstance(
                KeyProperties.KEY_ALGORITHM_AES,
                ANDROID_KEYSTORE
            );
            KeyGenParameterSpec.Builder builder = new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setUserAuthenticationRequired(true);

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                builder.setInvalidatedByBiometricEnrollment(true);
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                builder.setUserAuthenticationParameters(
                    0,
                    KeyProperties.AUTH_BIOMETRIC_STRONG
                );
            }

            keyGenerator.init(builder.build());
            return keyGenerator.generateKey();
        }

        KeyStore.Entry entry = keyStore.getEntry(KEY_ALIAS, null);
        if (entry instanceof KeyStore.SecretKeyEntry) {
            return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
        }
        return null;
    }

    @Nullable
    private BiometricPrompt.CryptoObject buildBiometricCryptoObject() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return null;
        }
        try {
            SecretKey key = getOrCreateKeystoreSecretKey(false);
            if (key == null) return null;
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            try {
                cipher.init(Cipher.ENCRYPT_MODE, key);
            } catch (KeyPermanentlyInvalidatedException invalidated) {
                // Regenerate Keystore key only if enrollment changed
                key = getOrCreateKeystoreSecretKey(true);
                if (key == null) return null;
                cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, key);
            }
            return new BiometricPrompt.CryptoObject(cipher);
        } catch (Exception ignored) {
            return null;
        }
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        BiometricManager biometricManager = BiometricManager.from(getContext());
        int strongStatus = biometricManager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG);
        int weakStatus = biometricManager.canAuthenticate(
            BiometricManager.Authenticators.BIOMETRIC_STRONG |
            BiometricManager.Authenticators.BIOMETRIC_WEAK
        );

        boolean available = (strongStatus == BiometricManager.BIOMETRIC_SUCCESS)
            || (weakStatus == BiometricManager.BIOMETRIC_SUCCESS);

        JSObject ret = new JSObject();
        ret.put("available", available);
        ret.put("strongKeystore", strongStatus == BiometricManager.BIOMETRIC_SUCCESS);
        ret.put("code", strongStatus == BiometricManager.BIOMETRIC_SUCCESS ? strongStatus : weakStatus);
        call.resolve(ret);
    }

    @PluginMethod
    public void authenticate(PluginCall call) {
        String title = call.getString("title", "KhataPOS Security");
        String subtitle = call.getString("subtitle", "Verify your identity to continue");
        String negativeText = call.getString("negativeText", "Use PIN");

        if (getActivity() == null) {
            call.reject("Activity unavailable");
            return;
        }

        BiometricManager biometricManager = BiometricManager.from(getContext());
        boolean supportsStrong = biometricManager.canAuthenticate(
            BiometricManager.Authenticators.BIOMETRIC_STRONG
        ) == BiometricManager.BIOMETRIC_SUCCESS;

        BiometricPrompt.CryptoObject cryptoObject = supportsStrong
            ? buildBiometricCryptoObject()
            : null;

        getActivity().runOnUiThread(() -> {
            Executor executor = ContextCompat.getMainExecutor(getContext());
            BiometricPrompt prompt = new BiometricPrompt(
                getActivity(),
                executor,
                new BiometricPrompt.AuthenticationCallback() {
                    @Override
                    public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                        super.onAuthenticationSucceeded(result);
                        boolean keystoreVerified = false;
                        if (result.getCryptoObject() != null && result.getCryptoObject().getCipher() != null) {
                            try {
                                byte[] sealed = result.getCryptoObject().getCipher().doFinal(
                                    "khatapos-unlock-probe".getBytes(StandardCharsets.UTF_8)
                                );
                                keystoreVerified = sealed != null && sealed.length > 0;
                            } catch (Exception e) {
                                call.reject("Keystore verification failed");
                                return;
                            }
                        }

                        JSObject ret = new JSObject();
                        ret.put("authenticated", true);
                        ret.put("keystoreBacked", keystoreVerified);
                        call.resolve(ret);
                    }

                    @Override
                    public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                        super.onAuthenticationError(errorCode, errString);
                        call.reject(errString.toString(), String.valueOf(errorCode));
                    }

                    @Override
                    public void onAuthenticationFailed() {
                        super.onAuthenticationFailed();
                        // Keep prompt open for retry; PIN fallback remains available via negative button
                    }
                }
            );

            int allowedAuthenticators = cryptoObject != null
                ? BiometricManager.Authenticators.BIOMETRIC_STRONG
                : (BiometricManager.Authenticators.BIOMETRIC_STRONG | BiometricManager.Authenticators.BIOMETRIC_WEAK);

            BiometricPrompt.PromptInfo promptInfo = new BiometricPrompt.PromptInfo.Builder()
                .setTitle(title)
                .setSubtitle(subtitle)
                .setNegativeButtonText(negativeText)
                .setAllowedAuthenticators(allowedAuthenticators)
                .build();

            if (cryptoObject != null) {
                prompt.authenticate(promptInfo, cryptoObject);
            } else {
                prompt.authenticate(promptInfo);
            }
        });
    }
}
