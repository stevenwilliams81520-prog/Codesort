# Code Sort

Save door, gate and keypad codes to the place they belong to. When you arrive, the code pops up.
Share codes with colleagues and vote on whether they still work.

- **Groups:** create a group for a company or depot and invite people with an invite code. Codes and votes reach everyone in the group automatically. The group owner can make people admins. Admins review codes (new, thumbs up, thumbs down) and approve or reject them.
- **End-to-end encrypted:** group names, addresses, locations, codes and member names are encrypted on the phone with the group's key. The key only travels inside the invite code, so Firebase (and whoever runs the Firebase project) only ever stores scrambled data.
- **Personal codes** ("Just me") stay on the phone only, and can be sent to someone as a file.
- **Importing merges, it never overwrites.** Places, codes and votes from everyone are combined. Each person's latest vote counts.
- **Approval:** the first code saved for a place is shown as *Unconfirmed*. A code becomes *Approved* once it has enough net 👍 votes (3 by default; change it in Settings). A newer code replaces the old one as soon as it is approved.
- **Alerts:** with alerts on, the phone's own GPS checks for saved places nearby. If the app is open, a pop-up shows the code. If it's in the background, you get a notification (by default it shows the place name only, not the code).

## Firebase setup (needed for groups)

1. In the [Firebase console](https://console.firebase.google.com), add a project (Analytics not needed).
2. **Authentication** → Get started → Sign-in method → enable **Anonymous**.
3. **Firestore Database** → Create database → choose a location (e.g. `europe-west2`, London) → start in **production mode**.
4. Firestore → **Rules** → replace everything with the contents of `firestore.rules` → **Publish**.
5. **Project settings** → Your apps → add a **Web** app → copy the `firebaseConfig` values into `www/js/firebase-config.js`.

Until step 5 is done the app works as before, and the Groups tab says groups aren't switched on.

### What the server can see
Group IDs, anonymous member IDs and roles, vote values (+1/−1), admin approve/reject decisions and timestamps. Everything that identifies a place, a code or a person is encrypted.

### Limits worth knowing
- Removing someone stops them receiving new codes, but they keep what was already on their phone and still hold the invite code. To fully lock someone out, create a new group.
- Membership is tied to the phone's app install. If someone deletes the app, they rejoin with the invite code. Make a second admin so a group isn't stuck if the owner's phone is lost.

## Project layout

| Path | What |
|---|---|
| `www/` | The app (plain HTML/CSS/JS, no build step) |
| `www/js/logic.js` | Data, voting, merging and arrival logic (unit-tested) |
| `www/js/device.js` | Capacitor plugin wrappers with browser fallbacks |
| `www/js/groups.js` | Group sync through Firebase |
| `www/js/crypto.js` | AES-GCM encryption, invite codes |
| `www/js/vendor/firebase.js` | Bundled Firebase SDK (`npm run build:firebase` to rebuild) |
| `firestore.rules` | Who can read and write each group's data |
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
