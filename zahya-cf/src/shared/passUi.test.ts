import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildQrPassFilename,
  hasClerkAuthCallbackInUrl,
  isIosDevice,
  resolveQrSaveStrategy,
  shouldShowGuestQrWarning,
  shouldShowSignupPrompt,
} from './passUi.ts';

test('buildQrPassFilename sanitizes store names, handles non-ASCII titles, and bounds token length', () => {
  assert.equal(buildQrPassFilename('qr_abc123', 'MELANIN Salon'), 'melanin-salon-qr-qr_abc123.png');
  assert.equal(buildQrPassFilename('qr_999', 'صالون زاهية'), 'zahya-qr-qr_999.png');
  assert.equal(buildQrPassFilename('qr/../bad?name', 'rashma_piercings'), 'rashma-piercings-qr-qrbadname.png');
  assert.equal(buildQrPassFilename('', ''), 'zahya-qr-pass.png');
});

test('shouldShowGuestQrWarning returns true only for loaded signed-out guests', () => {
  assert.equal(shouldShowGuestQrWarning({ isLoaded: false, isSignedIn: false }), false);
  assert.equal(shouldShowGuestQrWarning({ isLoaded: false, isSignedIn: true }), false);
  assert.equal(shouldShowGuestQrWarning({ isLoaded: true, isSignedIn: true }), false);
  assert.equal(shouldShowGuestQrWarning({ isLoaded: true, isSignedIn: false }), true);
  assert.equal(shouldShowGuestQrWarning({ isLoaded: true, isSignedIn: undefined }), true);
});

test('shouldShowSignupPrompt opens for loaded signed-out visitors and stays hidden for signed-in users', () => {
  // Never show while Clerk is still loading
  assert.equal(
    shouldShowSignupPrompt({ isLoaded: false, isSignedIn: false, dismissed: false, pageReady: true }),
    false,
  );
  // Never prompt if user is already signed in
  assert.equal(
    shouldShowSignupPrompt({ isLoaded: true, isSignedIn: true, dismissed: false, pageReady: true }),
    false,
  );
  // Stay closed once dismissed on that visit
  assert.equal(
    shouldShowSignupPrompt({ isLoaded: true, isSignedIn: false, dismissed: true, pageReady: true }),
    false,
  );
  // Do not interrupt active Clerk auth redirect/handshake
  assert.equal(
    shouldShowSignupPrompt({
      isLoaded: true,
      isSignedIn: false,
      dismissed: false,
      hasClerkCallbackParam: true,
      pageReady: true,
    }),
    false,
  );
  // Do not show while provider page is still loading
  assert.equal(
    shouldShowSignupPrompt({ isLoaded: true, isSignedIn: false, dismissed: false, pageReady: false }),
    false,
  );
  // Prompt automatically on every fresh open when loaded & signed out
  assert.equal(
    shouldShowSignupPrompt({ isLoaded: true, isSignedIn: false, dismissed: false, pageReady: true }),
    true,
  );
});

test('hasClerkAuthCallbackInUrl detects Clerk handshake parameters accurately', () => {
  assert.equal(hasClerkAuthCallbackInUrl('?__clerk_status=verified', ''), true);
  assert.equal(hasClerkAuthCallbackInUrl('', '#__clerk_ticket=tok_1'), true);
  assert.equal(hasClerkAuthCallbackInUrl('?tab=store', ''), false);
});

test('resolveQrSaveStrategy routes iOS away from Apple Files into Photos Share Sheet or Hold-to-Save modal', () => {
  const iphoneSafari =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
  const ipadDesktopMode =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
  const androidChrome =
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
  const windowsEdge =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

  assert.equal(isIosDevice(iphoneSafari, 5), true);
  assert.equal(isIosDevice(ipadDesktopMode, 5), true);
  assert.equal(isIosDevice(ipadDesktopMode, 0), false);

  assert.equal(
    resolveQrSaveStrategy({ userAgent: iphoneSafari, maxTouchPoints: 5, canShareFiles: true }),
    'ios_share_sheet',
  );
  assert.equal(
    resolveQrSaveStrategy({ userAgent: iphoneSafari, maxTouchPoints: 5, canShareFiles: false }),
    'image_hold_modal',
  );
  assert.equal(
    resolveQrSaveStrategy({ userAgent: ipadDesktopMode, maxTouchPoints: 5, canShareFiles: true }),
    'ios_share_sheet',
  );
  assert.equal(
    resolveQrSaveStrategy({ userAgent: androidChrome, maxTouchPoints: 5, canShareFiles: true }),
    'anchor_download',
  );
  assert.equal(
    resolveQrSaveStrategy({ userAgent: windowsEdge, maxTouchPoints: 0, canShareFiles: false }),
    'anchor_download',
  );
});
