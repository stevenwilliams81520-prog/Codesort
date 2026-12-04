# Codespot (working name)

Save door, gate and keypad codes to the place they belong to. When you arrive, the code pops up.
Share codes with colleagues and vote on whether they still work.

- **All data stays on the phone.** No server and no account. Codes are shared by sending a file (WhatsApp, email, AirDrop) or by copying them as text.
- **Importing merges, it never overwrites.** Places, codes and votes from everyone are combined. Each person's latest vote counts.
- **Approval:** the first code saved for a place is shown as *Unconfirmed*. A code becomes *Approved* once it has enough net 👍 votes (3 by default; change it in Settings). A newer code replaces the old one as soon as it is approved.
- **Alerts:** with alerts on, the phone's own GPS checks for saved places nearby. If the app is open, a pop-up shows the code. If it's in the background, you get a notification (by default it shows the place name only, not the code).

## Project layout

| Path | What |
|---|---|
| `www/` | The app (plain HTML/CSS/JS, no build step) |
| `www/js/logic.js` | Data, voting, merging and arrival logic (unit-tested) |
| `www/js/device.js` | Capacitor plugin wrappers with browser fallbacks |
| `ios/`, `android/` | Native projects (permissions already set) |
| `codemagic.yaml` | iOS → TestFlight and Android test APK builds |
| `tests/` | `npm test` |

## Building with Codemagic (from Windows)

1. Register the bundle ID `com.stevenwilliams.codespot` in the Apple Developer portal and create the app in App Store Connect.
2. Push this repo to GitHub and add it in Codemagic. It will pick up `codemagic.yaml`.
3. Run **iOS → TestFlight**. It uses the existing `Berfau ASC` integration.
4. Later, run **Android test APK** and install the APK on an Android phone.

After changing anything in `www/`, run `npx cap sync` (Codemagic does this for you).

## Notes for testing

- On first launch, iPhone asks for location "While Using". When you turn alerts on, choose **Always** (or change it under Settings → Codespot → Location) so alerts work in the background.
- iOS stops background location if the app is force-closed (swiped away). Leave it in the background.
- Continuous GPS uses battery. Turn alerts off when you finish work.
