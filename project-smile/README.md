# Project SMILE: QR code attendance

People scan a QR card at the door instead of signing a paper sheet. Each scan goes straight into a Google Sheet in the centre's own Google Drive. Each centre's monthly attendance tab fills itself in, and managers get a summary email every Monday.

This folder is the whole tool: a Google Sheet with a script attached (Google Apps Script), plus a scanner web page. There is no server to run and nothing to pay for apart from the scanners and printing.

## What it does

| Plain-English promise | How it works here |
| --- | --- |
| Everyone gets a QR card, printed straight from the sheet | **Project SMILE > Print QR cards**: ten credit-card-sized cards per A4 page. The QR code holds only the ID (like `SM0012`). |
| Scan in at the door: USB scanner or phone camera, green tick | The scanner page takes a USB scanner (it types the ID and presses Enter), the live camera, **a photo of the card** (for phones where the live camera won't open), or typing the number. |
| Every scan goes into one log | The **Log** tab: time, date, centre, ID, name, role, how (Scanner, Camera, Photo, Manual, Typed) and device. |
| Monthly attendance fills itself in | One tab per centre: names down the side, class dates across the top, ✓ for present, totals. Pick another month in cell B2. Rebuilt every hour, shortly after scans, and from the menu. |
| Managers get an email every Monday | Last week's numbers for each class, by role, plus everyone not seen in 3 weeks. The **Dashboard** tab shows the same. |
| Forgot their card? | **Forgot card? Find a name** on the scanner page, then confirm. |
| The Wi-Fi drops? | Scans are kept on the device (card IDs and times only, never names) and sent when the connection is back. Sending the same scan twice only counts once. |
| Lost card? | Print the same person's card again: same ID, so their attendance carries on. |
| Paste in the existing list | Paste into **Import**, then **Project SMILE > Import the pasted list**. Good rows get an ID. Duplicates and mistakes (a phone number that's too short, an unknown role or centre) go to **Check these** with the reason. |

The pilot tracks volunteers and teachers at five weekly classes: Kolam CC (Monday), PGP Hall (Wednesday and Thursday), Marsiling Temple (Wednesday) and Mariamman Temple (Friday). Seniors work the same way: give them the role `Senior`. Change the classes in the **Classes** tab.

## Where things stand

The code has been run here against a stand-in for Google Sheets and in a real browser (Chromium), with made-up names only. It has **not yet been run inside a real Google Sheet or on a real phone**. Do the [first real run](#first-real-run-checklist) and the [phone camera test](#phone-camera-test) before the pilot.

| Tested here | How |
| --- | --- |
| Setup, import and its checks, IDs, check-in rules, undo, late scans, centre tabs, Dashboard, Monday email, cards, scanner link, made-up data, and that a web app visitor can't run admin functions | `npm test`: 28 tests run the built `Code.gs` against a fake Google Sheet that copies Sheets' quirks (text turning into dates, ranges outside the sheet) |
| USB-scanner typing, live camera (a fake camera showing a card), photo of a printed card, find a name, undo, offline queue surviving a reload, wrong key, standalone page, every printed QR code reading back, ten cards per A4 page | `npm run test:browser`: 13 checks in Chromium |
| The camera blocked inside a sandboxed frame from another site (how Apps Script shows web pages), with the photo fallback working there | Same, in a frame built like Apps Script's |

| Not tested yet | Why |
| --- | --- |
| A real Google Sheet: authorising, the menu, triggers, sending the email, the web app | Needs a Google account. Use the checklist below. |
| iPhone Safari and Android Chrome | Needs the phones. Use the phone checklist below. |
| Apps Script's own frame | Google may not give the camera to Apps Script pages ([forum report](https://discuss.google.dev/t/camera-permission-in-web-app/333827)). If so, the page says so and offers the photo, or use the [standalone scanner](#standalone-scanner-optional). |

## Set it up

You need a Google account that will own the sheet (for the pilot, the centre's own account, after the NDA is signed; before that, your own account with made-up data).

1. **Make the sheet.** In Google Drive, create a blank Google Sheet called something like "Project SMILE attendance".
2. **Add the code.** In the sheet choose **Extensions > Apps Script**. Then:
   - Click the gear (**Project Settings**) and tick **Show "appsscript.json" manifest file in editor**. Back in **Editor**, open `appsscript.json` and replace everything with [`dist/apps-script/appsscript.json`](dist/apps-script/appsscript.json).
   - Open `Code.gs`, delete what's there, and paste all of [`dist/apps-script/Code.gs`](dist/apps-script/Code.gs).
   - Click **+** > **HTML** three times to add files called `Scanner`, `Cards` and `Link` (Apps Script adds `.html`). Replace each one's contents with [`Scanner.html`](dist/apps-script/Scanner.html), [`Cards.html`](dist/apps-script/Cards.html) and [`Link.html`](dist/apps-script/Link.html) from `dist/apps-script/`.
   - Click **Save project**.
3. **Run setup.** Reload the sheet. A **Project SMILE** menu appears (it can take a few seconds). Choose **Project SMILE > Set up or repair**. Google asks you to authorise the script: choose your account. If it says "Google hasn't verified this app", that's normal for a script you wrote yourself: click **Advanced**, then **Go to (project name)**. Then choose **Set up or repair** again. You should see a "Project SMILE is set up" message and the tabs.
4. **Turn on the scanner page.** In Apps Script, click **Deploy > New deployment**. Click the gear next to "Select type" and choose **Web app**. Set **Execute as: Me** and **Who has access: Anyone**, then click **Deploy** and copy the **Web app URL** (it ends in `/exec`).
5. **Get the scanner link.** In the sheet choose **Project SMILE > Get the scanner link**, paste the address and click **Save**. You get the link and a QR code: scan it with a phone's camera app to open the scanner there.
6. **Try it with made-up data.** **Project SMILE > Testing and security > Load made-up test data** adds 15 made-up people, six weeks of check-ins and six rows in Import, four of them with deliberate problems (a short phone number, a duplicate, an unknown role and an unknown centre). Look at the Dashboard and a centre tab, then try **Import the pasted list**. **Remove made-up test data** takes it all out again and leaves anything real alone.

Developers can use [clasp](https://github.com/google/clasp) instead of pasting: copy `.clasp.json.example` to `.clasp.json`, put in the script ID (Apps Script > Project Settings > IDs), and run `npx @google/clasp push` from this folder. It pushes `dist/apps-script/`.

### Why "Anyone" is safe enough

The scanner page runs as the sheet owner, so door phones don't need Google accounts. It only works with the **scanner key** that's in the scanner link, and it can only check people in, undo its own check-ins and read names and IDs (no phone numbers). Every other function checks that it's being run from the sheet by someone who can edit it. If a phone or laptop with the link is lost, use **Project SMILE > Testing and security > Change the scanner key**: every old link stops working.

## Using it

**Admin, once:** paste the list into **Import** (columns Name, Role, Phone, Centres, Notes; Role is Teacher, Volunteer or Senior; Centres can list several, separated by commas) and choose **Import the pasted list**. Check the **Check these** tab: fix a row, tick **Add anyway?** and choose **Add the ticked rows**. Rows that are still wrong stay there with the reason. To mark someone who has left, set their **Status** on **People** to Inactive. Don't delete people: their ID is never reused.

**Admin, cards:** **Print QR cards**, tick who needs one (filter by centre, or search a name for a lost card), **Make the cards**, then **Print**. If the print window doesn't open from the sheet, use **Download to print**, open the file and print it from the browser. Print at 100% (actual size) with headers and footers turned off.

**At the door:** open the scanner link (on a laptop with a USB scanner plugged in, or a phone). Check the centre at the top: it picks the centre with a class today when there's only one, and otherwise remembers the last one used on that device. Then:
- **USB scanner:** just scan. The page keeps the card number box ready.
- **Phone:** **Scan with camera**, and hold the card in the white box. If the camera won't open, **Take a photo of the card** does the same from a photo.
- **No card:** **Forgot card? Find a name**, type part of the name, tap it, then **Check in**.

A green tick means checked in. "Already checked in" is fine. A red cross means the card isn't on the list. The top of the page says whether everything has been sent. If it says **Offline**, keep the page open: it sends by itself when the Wi-Fi is back. A mistake can be undone from the list on the page.

**Managers:** the Monday email arrives at 8am (change the hour and the addresses in **Settings**). Open the sheet for the **Dashboard** and each centre's tab.

## Phone camera test

Do this on at least one iPhone and one Android phone, with the scanner link from step 5. Write down the phone model, the system version and the browser for each.

1. Open the scanner link in **Safari** (iPhone) or **Chrome** (Android). Choose a centre.
   - If it says "Sorry, unable to open the file at this time" on the phone but the link works on a laptop, the phone's browser is signed in to Google (often to more than one account), and Apps Script pages fail then. Open the link in an Incognito tab, or in a browser that isn't signed in to Google. Door phones should always use one of those.
2. Tap **Scan with camera**. Does the phone ask for the camera, and does the picture show? Hold a printed card in the box: does it check in within a couple of seconds?
3. If the camera didn't open, the page shows "The camera didn't open" and moves **Take a photo of the card** first. Tap it, take a photo of a card and confirm the photo. Does it check in?
4. **Find a name** and check someone in by hand.
5. Turn on airplane mode, scan or photograph a card (it says "Saved on this device"), turn airplane mode off, and wait: the top should change to "Online: everything sent". Check the Log tab.
6. On a laptop, plug in the USB scanner, click once on the page and scan a card.

If the live camera doesn't open on the Apps Script page but you'd like it to, try the [standalone scanner](#standalone-scanner-optional) on the same phone.

## Standalone scanner (optional)

Apps Script shows web pages inside a frame from another site, and Google may not give that frame the camera. `dist/standalone/` is the same scanner page built to run on its own (a page plus `sw.js`, which lets it open without a connection once it's been opened before). It talks to the sheet through the same web app address and scanner key, and gets the live camera because it isn't in a frame.

1. Put `dist/standalone/index.html` and `dist/standalone/sw.js` on any HTTPS static host. GitHub Pages under the centre's own account works and is free. The page holds no data and no key.
2. In **Settings**, put its address in **Standalone scanner address**.
3. **Get the scanner link** now shows a second link. The key is in the part after `#`, which browsers never send to the host. The page saves it on the device and takes it out of the address bar.

## Changing the code

Edit `src/`, never `dist/`. Then:

```bash
npm run build
```

```bash
npm test
```

```bash
npm run test:browser
```

Paste the changed files from `dist/apps-script/` into Apps Script (or `clasp push`). **The scanner page keeps running the old code until you publish a new version:** **Deploy > Manage deployments**, the pencil, **Version: New version**, **Deploy**. The address stays the same.

The browser tests need Playwright with Chromium (`npm i -g playwright`, then `npx playwright install chromium`). `npm run check-dist` fails if `dist/` doesn't match `src/`. CI runs all of this on pull requests that touch this folder.

| File | What's in it |
| --- | --- |
| `src/Config.gs` | Tab names, headings, the five pilot classes, Settings rows and their defaults |
| `src/Util.gs` | Dates, text, the admin and scanner-key checks, reading tabs by heading |
| `src/People.gs` | Import and its checks, IDs, Check these |
| `src/CheckIn.gs` | The web app (`doGet`, `doPost`) and the scanner calls (`apiBootstrap`, `apiSync`, `apiRefreshCentre`) |
| `src/Attendance.gs` | Centre month tabs, the Dashboard, and the summary the email uses |
| `src/WeeklyEmail.gs` | The Monday email and the hourly refresh |
| `src/Setup.gs` | The menu, setup, triggers, the scanner link |
| `src/Cards.gs` | The printable cards |
| `src/Demo.gs` | Made-up test data |
| `src/Scanner.html`, `Cards.html`, `Link.html` | The scanner page and the two pop-ups |
| `vendor/` | The QR code libraries, unchanged (see `vendor/README.md`) |
| `scripts/build.mjs` | Builds `dist/` |
| `test/` | The fake Google Sheet, the Node tests and the browser tests |

## Privacy and data

- Everything is in the owner's Google Drive: the sheet holds the list, the Log and the attendance. Nothing is sent anywhere else. The QR codes are drawn by a library inside the script, not by an outside service.
- The script asks only for what it needs: this one spreadsheet (not the rest of Drive), sending email as the owner, its own triggers, the sheet's menus, and the email address of the person using the menu.
- A QR card holds only the ID. The printed card shows the programme name, the ID and (if **Show names on cards** is Yes) the name. Nothing else.
- The scanner page gets names, roles and IDs, keeps them in memory only, and stores only card IDs, times and the centre on the device until they're sent.
- **Use only made-up names until the NDA is signed.** Made-up rows are all marked "Made-up test data" and can be removed in one go.

## Handing over

The triggers (the hourly refresh and the Monday email) and the web app run as whoever set them up. When the centre takes over:

1. The sheet should already be in the centre's own Drive (the plan is to build it there). If it isn't, have them make their own copy (**File > Make a copy** copies the script too, but not the triggers or the web app).
2. Signed in as the centre's account, open the sheet and choose **Project SMILE > Set up or repair**. This moves the triggers to their account, so the Monday email comes from them.
3. Still as them, deploy the web app again (step 4 above), paste the new address in **Get the scanner link**, then choose **Testing and security > Change the scanner key**. Give the new link to each door device. Old links stop working.
4. Signed in as yourself, open Apps Script > **Triggers** (the clock icon) and delete your own triggers. (If both run for a while, the Monday email still only goes once a week.)
5. Remove your own access to the sheet.

## Limits

- Google's free accounts allow about 100 emails a day and 90 minutes of trigger run time a day. The hourly refresh takes a few seconds and the Monday email is one email, so this is far below both.
- Check-ins are written one batch at a time (a lock stops two doors writing at once), so many scanners at once just queue for a second.
- The tabs are rebuilt by reading the whole Log. Several thousand rows a year is fine. If the Log grows past roughly 50,000 rows, start a new sheet for the new year.

## First real run checklist

Things the tests here can't prove, to check once in a real sheet with made-up data:

- [ ] The menu appears and **Set up or repair** runs after authorising, creating all the tabs.
- [ ] **Load made-up test data** fills the Dashboard and the four centre tabs.
- [ ] **Import the pasted list** with the made-up Import rows: 2 added, 4 set aside in **Check these** with reasons.
- [ ] **Print QR cards** shows the cards; **Print** or **Download to print** gives ten cards on an A4 page that print at the right size.
- [ ] **Get the scanner link** gives a link that opens the scanner page, and its QR code opens it on a phone.
- [ ] A scan on the scanner page appears in the Log within a few seconds, and in the centre tab within a minute.
- [ ] **Send the Monday email now** delivers the email.
- [ ] In Apps Script > **Triggers**, `smileHourly` (hourly) and `smileWeeklyEmail` (Mondays) are there. After the next hour, the Dashboard's "Updated" time has changed.
- [ ] Opened in a private window with no Google sign-in, the scanner link works, and without `?key=…` it says the link isn't complete.
- [ ] The phone camera test above.
