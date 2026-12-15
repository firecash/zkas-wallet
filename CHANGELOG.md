# Changelog

Entries describe what changed for the person using the wallet. Where a fix was
caused by an earlier change in this same list, it says so — the sequence is
more useful than the tidy version.

## 1.0.54 — 2026-12-15

Same engine and signers as 1.0.53 (zkas-rusty `cbf15754`; browser engine `5f5d7ad3`; zkas-signer `d09bdd3a` in the app, `cb03295` in the phone engine).

- **The balance reads at a glance: `3,549.76 ZKAS`, not `3,549.76786369 ZKAS`.** It is cut to two decimals, never rounded up, so it never shows more than you hold. Tap (or click) the figure for the exact amount, tap again for the short one; on a computer, hovering shows the exact amount too. A balance under 0.01 keeps every decimal. The last balance shown while the wallet service cannot be reached reads the same way.
- **Explore on a computer: no empty band between the live view and the figures.** "Full view ↗" had a strip of its own under the live view; it now sits at the top, next to "Live".
- Services lists RK-Stratum above K1Pool again. 1.0.53 had put K1Pool back on top when it took XT.com from services.zkas.info, whose own list was never changed; the list there now has the same order, so 1.0.53 shows it too.

## 1.0.53 — 2026-12-15

Same engine and signers as 1.0.52 (zkas-rusty `cbf15754`; browser engine `5f5d7ad3`; zkas-signer `d09bdd3a` in the app, `cb03295` in the phone engine).

- **Settings opens on the settings themselves.** Security (app lock, fingerprint, PIN for payments, recovery phrase, backup file, the wallet's view-only key) and Wallets (your wallets, contacts, a new address each time, vote, chat, moving to a new device) are on the first screen, one tap each; the view-only key was four taps away. The settings you rarely change (lock timer, sent-payment history, wallet tools, signing a message, combining coins, checking the network again, fast sync, network node, access token) are together on Advanced, two taps away instead of four. Every setting keeps its value.
- **The live view of the network shows in the Mac app.** Explore had an empty box there. If the live view cannot be shown, Explore now says so and offers a link to it instead of an empty box.
- Services → Get lists XT.com next to NonKYC.
- Switches in Settings no longer stick out past the edge of their row.

## 1.0.52 — 2026-12-15

1.0.52 itself, after 35 release candidates: everything in rc1–rc35, plus what follows. Engine on phones and desktops: zkas-rusty `cbf15754` (a mining payout to any of your addresses is found, not only to the first 256; history knows which of your addresses was paid; the payment checks below). Signer in the app: zkas-signer `d09bdd3a` (your addresses from your viewing key, and the checks below); the phone engine's zkas-signer stays `cb03295`. Browser engine: zkas-rusty `5f5d7ad3`.

- **A new address each time you open Receive.** Every one pays into this wallet for good and is found by its scan. You can name one ("Who is this address for?"), and **Your addresses** lists them (paid, shared, hidden) with your main address pinned for mining and anything that needs one fixed address; the paid ones come back after a restore. Settings → "A new address each time I open Receive" turns it off, for an exchange that only sends to an address saved in advance.
- Send says when an address is one of your own; History shows the name of the address a payment arrived on.
- **Your device checks more before it signs.** When the wallet service prepares a payment for your phone or computer to sign, the device now also checks that the recipient's part carries the memo you typed and that a payment to your own wallet (merging notes) can be read by it, so the service cannot make a payment unreadable or change its memo.
- Addresses only ever come from your own wallet's key; Remove wallet also clears that wallet's address list and names.
- Explore keeps the live view shown when you come back to it (it read "Live view unavailable" for 20 s after switching tabs). Where the wallet runs is a button that switches it. Services lists RK-Stratum above K1Pool.

## 1.0.52-rc35 — 2026-12-09

Same engine and signer as rc34 (zkas-rusty `d7fdf78c`, browser engine `9f8098e6`, zkas-signer `cb03295`).

- **The app starts again on older Macs and older Safari and iPhones.** rc34 stopped at start on macOS and iOS with Safari before 16.4 ("Invalid regular expression: invalid group specifier name"), caused by rc34's own phone key search. The wallet no longer uses any syntax those browsers cannot read, and a test keeps it that way.
- Adding a contact works on Safari before 15.4.
- **When the wallet cannot start, it says why.** Instead of a loading screen that never ends, a start failure (on any device or browser) shows the error, with Technical details (the exact error, where it happened, the version and the platform) and Copy, so it can be sent to us. The same details are on the error screen inside the app.
- Every release is now checked to run on Safari 14 and newer (macOS 10.15, older iPhones) before it ships.

## 1.0.52-rc34 — 2026-12-09

Engine: zkas-rusty `d7fdf78c` (reopening the app on a phone: synced in ~6 s after 5-15 min away instead of 22-55 s, no false "synced" while it catches up, your only wallet is never unloaded, the chain-file lists are kept and only rechecked, the save on leaving is instant; a payment reads Confirmed ~1.5 s after it is sent instead of ~4 s; plus everything in `4ca3f46f`: voting works from a phone: who pays for posting a ballot is decided before proving, new coins say when they can vote, a later-anchor poll can be voted at once; plus everything in `dfcbc0f3`: near the tip each block is read once, ~8x fewer bytes on a slow link; a payment in the mempool shows within seconds; reopening skips the wait for the node and a re-check of a wallet already verified; pages stay large on a link slowed by round trips; a failed or landed payment is remembered across restarts; also everything in `ef63172f`: a phone on a slow link no longer gets stuck near the tip; money arriving shows while the wallet catches up; a moved wallet keeps its scan; light sync reads the windows that may hold your payments from the chain files, never from the node; progress is saved during catch-up; the newest hours come from signed chain files). Signer: zkas-signer `cb03295` (the engine reconnects as soon as the app is back on screen; network libraries no longer flood the engine log). Fixes the phone problems in rc33. Browser engine: zkas-rusty `9f8098e6` (branch rc34-web: `web-arriving` `1f8f970e` merged onto `d7fdf78c`, so a wallet in this browser shows money arriving while it catches up and names the coin that pays for posting a vote, as the phone does).

In short: a fix for phone wallets whose key could be overwritten, with a way to get it back; voting from phones; the app is synced again within seconds when you come back to it; payments read Confirmed at once; paste fixes; screens that fit phones; and Explore that appears at once.

- **Your keys are kept apart (important).** Since 1.0.46, adding an account on a phone without an app lock could overwrite the first wallet's key on that phone. Each wallet's key is now kept under that wallet alone, the phone's master phrase is never replaced, and at the next start every key is put back where it belongs. A key that was overwritten is looked for in this phone's own storage; when it cannot be found the screen says so plainly and offers every way back (recovery phrase, backup file, Key check). Remove wallet keeps every key that is not provably the removed wallet's own. Update in place: do not uninstall or clear the app's data first.
- **Voting from phones.** Who pays for posting a ballot is decided before anything is proven, so a vote from a phone goes through; a vote that cannot be posted now says why and when; new coins say when they can vote; a vote row says what became of the vote.
- **Back in seconds.** Coming back to the app after 5-15 minutes, the wallet is synced in about 6 s instead of 22-55 s, never says "synced" while it is still catching up, and keeps your wallet loaded. Near the newest block each block is read once, about 8x fewer bytes on a slow link, and a payment waiting in the mempool shows within seconds.
- **Confirmed at once.** A payment reads Sent when it is submitted and Confirmed about 1.5 s later, as soon as the chain has it (it used to read Confirming for its first hour); a payment the wallet service hands back reverts; money arriving is announced once.
- **Paste.** An empty clipboard on Android says it is empty, and text that is not an address leaves Send as it was.
- **Fits phone screens.** Layout fixes found by drawing every screen at 320-411 px wide in six languages; the balance glow has no hard edge.
- **Explore appears at once.** The Explore scene and its numbers are kept on the device and appear at once, the live view is kept (paused, not reloaded) while you are elsewhere, and each tile is drawn as its answer lands.
- Payment alerts arrive on Android Chrome and iPhone home-screen apps; Erase this device also deletes the engines' wallet files; a payment that may have gone out is checked again every 5 s by itself.
- **Every screen scrolls again.** In rc33 Home, Explore and Services did not scroll on phones (caused by rc33's own page layout change). A sheet now closes with its screen, and View on explorer closes the payment sheet.
- **ZKas against Zcash is back on phones** under the live view in Explore.
- **Clear of the status bar.** On Android 15 the wallet sits between the clock line and the navigation bar, so close buttons no longer land on the battery line, and the keyboard no longer covers fields.
- **Your language from the first screen.** The wallet opens in the phone's language instead of English and then redrawing; more phone language settings are recognised; the fingerprint prompt, backup restore errors and Android notifications follow your language.
- **Chat on phones.** Room tabs show their names, the message you tap for reply or reaction stays in place instead of showing twice, and in Arabic, Persian and Urdu the reaction bar stays on screen.
- The bottom bar no longer keeps the last tapped tab lit.
- **Money arriving shows at once.** A payment shows as "arriving" on Home and in History while the wallet is still catching up, and becomes spendable when it matures.
- **No more stuck sync on slow mobile data.** Pages from the node are sized to the connection and never dropped half-way, so the wallet reaches the newest block instead of retrying forever.
- **Calmer warnings.** "Not updating" appears only when the wallet has really stopped; a slow node says so plainly.
- **Moving the wallet is fast.** The scan done in the old place is carried over instead of downloading and scanning everything again (7 s instead of nearly 3 minutes in our test).
- **In this browser too.** A wallet running in this browser shows money arriving while it is still catching up, as the phone does. Moving a wallet out of the browser now carries its scan as well: in our test the ZKas service was up to date 41 s after the move instead of 11 minutes and 1.2 GB, and the phone engine in 2 s instead of 147 s and 523 MB. When the scan cannot be carried, the move says so instead of ticking "Saving your place".
- **Chat works like Telegram.** Tap a message for the menu, double tap to like, swipe to reply, tap anywhere outside to close; one reaction per person.

## 1.0.52-rc33 — 2026-12-07

Engine: zkas-rusty `e52bdbac` (fast restore stays on after a failed check, faster phone sync, a new wallet can spend in seconds, delete route, private logs). Signer: zkas-signer `2f3a582` (refuses an address from another network).

- **Fingerprint opens, PIN pays.** An option in Security: the fingerprint opens the wallet to look, and sending, signing, voting, showing the recovery phrase and every export ask for the PIN after Review. Wrong PINs wait longer each time. The fingerprint key on Android now needs a real fingerprint to be read. Backup files and viewing keys now need the typed PIN, and secret screens are kept out of screenshots and the app switcher.
- **Your own currency.** Look and language lets you pick the currency next to your balance (or none, which stops price checks). A price older than an hour is not shown.
- **Safer amounts and addresses.** "1,000.50" can no longer turn into 100050; an address from a test network is refused; a payment still being sent when the wallet locks is not sent twice.
- **A calmer wallet.** One status line, one notice line, History grouped by day, a Send sheet with Review, a PIN step, and a clear Done or Not sent. Dark by default; your theme choice is kept.
- **Settings in five groups** (Security, Wallets, Where it runs, Look and language, About), and one "Where your wallet runs" screen that moves the wallet in one step and puts everything back if the move fails.
- **First run in one tap.** Create opens the wallet at once; Receive asks you to write down the 12 words first. Restore asks "About when did you first use it?" instead of a block number.
- **Faster.** Review no longer freezes for seconds, History stays quick with thousands of payments, the QR scanner uses a fraction of the power, Explore loads its live view only when shown and it uses a fifth of the power, the wallet opens and unlocks faster, and a new wallet is ready to receive at once.
- **Faster sync.** Restores keep fast sync after a failed check, phones download and scan in parallel, and a new wallet can spend within seconds instead of ten minutes.
- **Voting you can read.** Vote rows fit on phones, "could not load" is no longer shown as "no polls", no "Won" without a result, Register and Delegate ask first and show the fee, errors are plain sentences, sealed polls hide their bars until they close, and votes export to CSV as votes.
- All texts in 25 languages.

## 1.0.52-rc32 — 2026-12-04

Engine: zkas-rusty `91112fba` (history rows name vote transactions). Signer: zkas-signer `3475559`.

- **Voting in History reads as what you did.** "Voted · Yes in “Poll title”", "Joined a voter roll", "Created a poll", with the fee shown small, never as a payment. A vote posted as several transactions is one row. Its details name the poll and your choice, list every transaction and open the poll.
- **The Vote page puts open polls first.** Finished polls fold under "Past polls" with "Final result", the winning choice marked, and "You voted" on polls you voted in. A poll nobody voted in says so instead of showing empty bars, and polls closed long ago no longer say the count is settling.
- Voting texts in all 24 languages.

## 1.0.52-rc31 — 2026-12-03

Engine: zkas-rusty `af962fc6` (light chain files, probe files and slice witnesses). Signer: zkas-signer `3475559`.

- **Syncing downloads far less.** "Run on this phone", the desktop and the browser read a light form of each 12-hour block of chain data where it is published: about half the bytes, and about a fifth for a block that holds nothing for the wallet once its coins are settled. Only the hundred-block stretches that may pay or spend the wallet are read in full from the node (on phones and desktop) or the whole 12-hour block from the same mirror (in the browser), so the mirror learns nothing new.
- **Much less memory on phones and desktop.** A wallet holding an old coin no longer keeps every piece of chain data since that coin: it keeps a few values per coin and about half a day of chain data. A wallet saved in this mode is rescanned from its birthday if opened by an older version of the app.
- Voting with coins kept this way at an older poll snapshot reads the snapshot's state from the node or gateway first.

## 1.0.52-rc30 — 2026-12-01

Engine: zkas-rusty `fc37e06c` (wallet daemon with coin-holder voting and memo details). Signer: zkas-signer `3475559`.

- **Coin-holder voting.** Settings > Vote, and a "Poll open" line on the wallet home when there is a poll this wallet can vote in. Vote with the coins held at a poll's snapshot, make a poll, share it with a link, and see the running count. Private polls (voter rolls), sealed votes and delegation are in the app too. Votes show in History as "Vote · Ballot posted", "Poll announced" and so on.
- **Memos everywhere.** A sent payment keeps its recipient and memo in History on every device. A memo received while the wallet was closed now appears within about an hour on phones, desktop and in the browser (it waited for a 12-hour block of chain data, or was lost on phones after ~30 hours). The memo field shows how much of its 512 bytes is used when it is nearly full. Received memos are cleaned of hidden characters, and the CSV export cannot be turned into spreadsheet formulas.
- **Sounds and animations.** A coin chime the moment a payment arrives, a whoosh when one is sent, a coin burst on the balance and a "Sent" card. Both can be turned off in Settings > Appearance. On Android, payment notifications play the chime, and are silent when sound effects are off.
- **Desktop on RHEL, Rocky and Alma Linux** shows the dollar value again (the AppImage could not verify HTTPS certificates on those systems).
- Clearer messages when a payment is refused because the wallet's view of the chain was out of date, and when a vote cannot pay its posting fee yet.

## 1.0.52-rc29 — 2026-11-07

Engine: zkas-rusty `312c6fb` (the zkas-v1.0.14 wallet daemon).

- **Desktop installs node zkas-v1.0.14** (Linux x86_64, Windows x86_64, macOS Apple Silicon and Intel) from zkas.info/downloads/node/1.0.14/, verified against its SHA-256. No consensus change; the node gains TCP keepalive on gRPC client connections, and the bundled wallet daemon is this week's.

- **iOS: the on-device engine ships.** `ZkasEngine.xcframework` is now published for every engine version at `zkas.info/downloads/ios/engine/<version>/`, built from Linux without Xcode; `scripts/fetch-ios-engine.sh` installs it so `ios/App` builds with "Run on this phone" like Android. On iOS the engine serves loopback only and HTTPS goes through the system's Security framework.

Everything below is on `main` and in no build yet.

- **A retry after a lost answer can no longer pay twice.** The Confirm screen prepares the
  payment early under one request id, and the send path drew a second one for itself; walletd
  had recorded the broadcast under the first. After "no answer from the server", the retry
  therefore asked under an id the server had never seen, was handed a new payment from other
  coins, and paid again. The retry now reuses the id the payment was actually sent under and is
  answered "already sent".
- **"Outcome unknown" is reported as unknown, not as a failure.** The server's 504
  `outcome_unknown` and a proxy's 5xx page during a slow broadcast both used to read as "failed",
  which dropped the request id and let a retry build a new payment. Both now keep the id and say
  the payment may have gone out; a 4xx page before the server is still a plain failure.
- **Browser mode: spendable the moment the wallet is up to date.** A wallet back after two
  days showed "Up to date" with nothing spendable for about two minutes; the new web engine
  makes it spendable at once, with the first payment proving in about 32 s at worst and later
  ones in about 5 s. The Send screen no longer says "still catching up" on a synced wallet.
- **Browser mode writes far less.** The checkpoint (every leaf since the wallet's oldest note)
  was saved after every second segment of a restore, hundreds of MB of browser storage per day of
  chain for a wallet holding one old note. It is saved when the wallet's own state changed (a
  note found, a spend parked) or every 20 segments, and at the end as before.
- **Browser mode trusts the signed chain files over a disagreeing node.** The tip check used to
  discard the wallet's data and rebuild when the node's tree disagreed with the wallet's; when a
  signed segment boundary the wallet ingested at that block matches the wallet, the node is the
  wrong party and nothing is discarded.
- **Android: the low-memory diagnostic reports bytes freed.** The engine now really releases
  its page cache and witness caches on a memory warning (it used to free nothing); the
  diagnostic field is `freed_bytes`.

## 1.0.52

Fixes a wallet that stopped making progress and never recovered, and sending
being refused by the network. Both were server-side; this build is the half that
had to change with them. Also moves everything off GitHub, whose account was
suspended on 23 October.

### Highlights

- **A wallet stuck on "Opening…" now opens.** If your wallet had been synced
  before, the app checked its saved progress against the node and, when the node
  could not confirm it, retried that check about once a second — for ever,
  silently, while the screen said "Opening…". It never gave up and never said
  why. The node can now confirm the progress and the wallet resumes from it
  instead (about 300,000 blocks in two minutes in testing) rather than starting
  over or hanging.
- **The node address works without a port.** `seed.zkas.info` typed or saved
  without `:16110` meant port 80 — the web server, not the node — and every call
  failed as "cannot reach the ZKas node". The port is added when it is missing,
  an address already saved without one is repaired, and a pasted browser URL
  loses its `https://` and any path. A port that cannot be dialled (`0`, or
  anything above 65535) falls back to the default **and the app now shows the
  address it will actually use**: it used to display the port you typed while
  connecting somewhere else.
- **Switching wallets syncs the one you are looking at.** A phone has a single
  sync slot, and the wallet you had just switched away from kept it while it
  caught up — so the wallet on screen did not sync at all (measured: never
  within a minute; now about 50 seconds).
- **The app stops leaking connections to the node.** Each time the connection
  dropped and was re-established, the old one was abandoned but kept redialling
  for ever: two more every time. Enough phones doing that filled a public node's
  connection slots, which is what made it unreachable for everyone. Connections
  are now closed properly and stay at two.
- **"Connected" no longer appears before the node has answered.** For the first
  30 seconds after launch the app claimed a connected node at block 0 even when
  it could not reach one.
- **A black-and-green wallet.** The app now shares the palette of the ZKas pool
  site: a near-black, green-tinted ground, green section labels, and hairline
  borders that actually show where one block ends and the next begins. The old
  cards sat barely a shade above the page, so they read as grey slabs floating
  in the dark; the structure now comes from the edges and the labels rather than
  from the fill. Numbers are set in a monospace face with aligned digits, so a
  column of amounts lines up. KAS keeps a blue of its own, so a merge-mined
  payout is not mistaken for a ZKAS one at a glance.
  - Everyone lands on the new green once, including people who had picked
    another accent colour — an accent chosen before this existed was a choice
    against the old teal, not against a green nobody had seen, and leaving it
    in place made the change invisible. Pick any accent after updating and it
    is kept for good; **Teal** is still in the list, next to the new **Green**.
  - Light mode gets its own darker green: the bright one is unreadable on white
    (it measures 1.70:1, where 4.5:1 is the readable minimum).
- **A wallet that stopped at "99.9%" and never moved again now catches up.** The
  wallet service loaded a wallet inside the request that asked for it, and this
  app gives a request 10 seconds. A wallet with a long history takes longer than
  that to open — measured up to 208 seconds for one with 276,000 notes — so the
  app gave up, the service threw the half-finished work away, and the next check
  started over. A wallet in that state could never finish opening, and a wallet
  that is not open is not scanned, so it sat at the same number indefinitely.
  Opening now runs to completion whether or not the app is still waiting. Of the
  wallet loads measured after the fix, 28% took longer than 10 seconds — every
  one of those would previously have been lost.
- **"99.9%" was also never going to read 100%.** A fully caught-up wallet
  deliberately rests about 200 blocks behind the tip, so that figure is what
  healthy looks like. The number not *advancing* was the fault; the number itself
  was not.
- **Sending works again.** The network began requiring every payment to name the
  block its proof is anchored to, and refused anything that did not with "anchor
  not final". This build's signer produces that, which is why it is required
  rather than optional: an older build cannot have a payment accepted.
- **A payment is no longer refused only after the proof is built.** The wallet
  checked that its anchor was not too old but never that it was too new, so a
  too-recent anchor was proved — seconds of work on your own machine — and then
  rejected by the network with the same unhelpful message either way.
- **Updating no longer resets your scan.** On a version change the service could
  decide a perfectly good scan disagreed with the chain and start it again from
  scratch; reported as "I was at 8%, updated, and it reset to 0". It no longer
  treats "the node cannot confirm this yet" as "this is wrong".
- **Progress now says something useful.** Speed, an estimate of time remaining,
  and how far behind you are, with the service's own settlement margin kept
  separate from real lag so a caught-up wallet does not read as behind.
- **A new Diagnostics screen** with a live log, a summary and an export, for when
  something needs reporting. Secrets are removed before anything is written or
  exported — your recovery phrase, the wallet's access token and its viewing key
  never appear, including inside file names and paths.
- **Engine logs are no longer empty.** The desktop app runs the wallet service
  inside itself, and nothing was collecting what it said, so the log view showed
  a single startup line. It now shows the real thing.
- **A node update is shown in the wallet**, not only on the Node page. On this
  chain a node that has not taken an upgrade stops accepting payments, so it is
  not something to find only if you happen to look.
- **Translations** for twelve messages that had been appearing in English on
  every non-English device, including what the wallet says when a payment's
  outcome is genuinely unknown, and for the new Diagnostics screen.

### Known issues

- **Installing the node or the merged-mining bridge from the desktop app fails.**
  Those archives were published on GitHub and did not survive the account
  suspension. Everything else works; only those two downloads are affected.
- Desktop builds for Windows and macOS are not published for this version.

## 1.0.51

Fixes the light wallet calling a working daemon unreachable — reported as the
newest build showing "Can't reach the wallet service" against the public daemon
where older builds worked.

### Highlights

- **"Can't reach the wallet service" no longer appears on a daemon that is
  answering.** The wallet gave its own status check a 4-second deadline while
  every other request gets 10. That was chosen for a local engine, which holds
  its one wallet in memory and replies instantly — but the public daemon serves
  thousands of wallets, keeps a few in memory, and reads one from disk before it
  can answer, which routinely takes longer than four seconds. Five checks in a
  row missing the deadline raises that screen, so the short deadline made it
  appear roughly four times as often: about a 30% chance of being told the
  service was unreachable while it was working normally, against about 7% before.
  The deadline now matches what it is talking to.
- **A slow answer is no longer treated as no answer.** A check that times out
  means something accepted the connection and is still working on the reply; a
  refused connection means nothing is there. The wallet now waits considerably
  longer before giving up on the first, and still gives up quickly on the second.
- **A momentary hiccup between the daemon and the chain no longer blanks the
  wallet.** One status reply arriving while that link was reconnecting replaced
  everything with "Can't reach the network", even though the balance, the address
  and receiving were all unaffected — the only thing genuinely unavailable in
  that state is sending a new payment. It now has to persist for six seconds
  before it is shown, the same hold already used for the sync indicator.

## 1.0.50

A staging build for the fork window. The app itself is unchanged from 1.0.49 —
same engine, same signer, same fixes; only how release pages are written changed.

### Highlights

- **The upgrade deadline no longer falls off the download page.** Each release
  page carries the previous two versions' notes, which is right for ordinary
  changes and wrong for a deadline: the security fork was announced in 1.0.46, so
  by 1.0.49 — published on the morning of the cutover, with activation a day
  away — the warning had aged off the one page someone upgrading actually opens.
  A dated notice now stays on the latest release for as long as that date is
  still ahead, and sits above everything else.

## 1.0.49

The Android crash at the end of a sync, found from a screen recording: the
progress climbs 99.3, 99.5, then the app dies at 99.8 — every time, and the sync
finishes on the next open.

### Highlights

- **The wallet no longer dies at the end of a long sync.** The last step of a
  sync is the heaviest one in the whole app, and it was asking for about twice
  the memory it needed. Until a wallet has caught up it keeps every record since
  the day the wallet was created, and the moment it catches up it saves all of
  that to disk — building the whole thing in memory twice over to do it. On a
  phone, which is allowed only a few hundred MB no matter how much the device
  has free, the system killed the app right there. It now builds it once. The
  saved file is byte-for-byte what it was, so nothing needs re-syncing.
- **A sync that is interrupted keeps what it had.** The saved file is now
  committed to storage before it replaces the previous one. It was being swapped
  in while the system still had the contents in a write buffer, so a crash or a
  flat battery at that moment could leave a file that looked valid and contained
  nothing — and the next open would start the whole scan again.
- **The app can now say why it closed.** Nothing was recording it, so three
  releases were spent reasoning about which part of the app the crash came from.
  Android has kept that answer since version 11, and the engine log you can send
  from Settings now starts with it: out of memory, a crash inside the wallet
  engine, a freeze, or simply "you swiped the app away". Those have nothing in
  common to fix, and the log also now carries a line for any internal fault
  inside the engine, which previously left no trace at all.
- **Memory is budgeted against what this app is allowed, not what the phone
  has.** The engine kept several wallets fully loaded based on the device's free
  memory, which is not the limit that gets an app killed — the per-app limit is,
  and it is far smaller. It now asks Android for the real figure, and keeps
  fewer wallets loaded on a phone. Switching between wallets may take a moment
  longer; it was buying that speed with the headroom the sync needed.
- **One internal fault no longer disables the engine permanently.** A fault
  while the engine was starting or stopping left a lock that every later call
  tripped over, including the once-a-second check the app makes — so a single
  problem became a wallet that could never run again until the app was
  reinstalled.

## 1.0.48

A reported failure that was never the wallet's fault, and a correction to one of
1.0.47's own fixes.

### Highlights

- **A payment that fails because of the node you are using now says so.** A user
  could not send coins about three months old while running the wallet on their
  own computer, and the same payment went through after switching the chain
  source to a public node. A node that does not keep the full shielded history
  cannot show a spend the notes that were created before its retention point, so
  the wallet reported a shortfall against a balance the user could see — and
  nothing on screen connected that to the node. The error now names the node's
  history limit and the two ways out: switch the chain source to a public node,
  or run your own node with `--archival`. Nothing is lost either way; through a
  node with the full history those coins spend normally.
- **Leaving the app mid-sync is less likely to get the app killed.** 1.0.47
  stopped the wallet from throwing away sync progress whenever you switched
  away, but it held on to that memory too stubbornly: it also ignored the
  system's later, more serious warnings while a sync was running. Those are the
  ones that come just before Android kills the app, and being killed costs more
  than the work it was protecting. It now yields at that point and keeps the
  memory only through the routine "you are in the background" signal.

### If you are running your own node

A node without the full shielded history can only show your wallet the coins
created after its retention point. Spending older coins through it is not
possible — not a wallet limitation, and nothing is at risk — so either point the
wallet at a public node for those payments, or run yours with `--archival`.

## 1.0.47

Two things people reported on Android: the app crashing when opened while a wallet
was still syncing, and a sync that appears to start over every time you leave the
app. Same area, different bugs.

### Highlights

- **The app no longer crashes while a wallet is syncing.** The service that keeps
  the engine alive during a sync asked Android for foreground status without
  handling a refusal — and Android refuses when the request lands while the app is
  in the background, or when the daily budget for this kind of background work is
  spent. A refusal arriving with nothing to catch it closes the app. Reported as a
  crash on the first open of the day, once per wallet, with the sync completing
  normally on the second attempt — and that crash also skipped the orderly save, so
  scan progress since the last checkpoint went with it.
- **Leaving the app no longer throws away sync progress.** Android sends a signal
  when the app's screen is no longer visible, and the wallet was treating it as a
  low-memory emergency: it handed back the engine's decoded-leaf cache every single
  time you switched apps. The block scan itself kept its place, but the expensive
  part — building the spend witnesses, which is what the percentage near the end of
  a sync is showing — had to start again. Check your phone a few times during a long
  sync and it could never finish. Real memory pressure still releases that cache, and
  being about to be killed still does; being tabbed out does not.
- **A sync that outlives the app being killed resumes properly.** The app asked to
  hold the engine open once per sync and then assumed it had it, so when Android
  stopped that service — its own decision, or the background budget running out —
  nothing ever asked again, and the engine was frozen at the next switch away. It is
  re-asserted once a minute while syncing now, and not at all once synced.

### Also

- Asking to hold the engine open is idempotent, so a sync costs one request a minute
  instead of one per status poll.
- The memory-level decision is now a plain function with tests. The bug it replaces
  compiled, linted and ran correctly while doing the opposite of what it said, because
  Android's memory levels are not ordered by severity — "your UI is hidden" sorts
  above "memory is critical".

## 1.0.46

**The security fork. Any build older than 1.0.46 stops being able to pay at
mainnet DAA 6,983,500 — about 15 October 2026, 15:00 UTC.**

The trigger is the DAA score, not the clock: the dates here are estimates from
the block rate and the chain can reach a score earlier than the estimate says.
The separate cutover at DAA 6,897,100, after which a ZKas coinbase may carry no
merge-mining tag, was reached on 14 October — ahead of its own estimate.

From activation a shielded spend must name the post-fork anchor block it was
built against, and a node judges it by that block's anchor-log entry. Builds
before 1.0.46 sign unnamed spends, which post-fork nodes refuse — so an older
wallet cannot pay after the fork. It is refused cleanly rather than sent wrong,
but it cannot pay.

This release rebuilds the parts that sign: the on-device engine in the Android
app, the WebAssembly signer the web and desktop wallets use, and the desktop
binaries. All three now come from the fork code (zkas-rusty 01ac1865).

### Highlights

- **Spends name their anchor block**, so they are accepted after the fork.
  Nothing changes in how you send; a wallet that is not upgraded simply stops
  being able to pay once the fork activates.
- **Sends pause around the fork.** The daemon holds them from about 600 DAA
  before activation to about 1,260 DAA after — roughly 32 minutes — because a
  spend built against a pre-fork anchor cannot be judged by the post-fork
  rules. Balances, receiving and history are unaffected.
- **Desktop builds are pinned to the fork commit.** Desktop CI used to build
  against whatever the node repo's default branch happened to be, so the 1.0.45
  desktop binaries carry a superseded activation score and must be replaced.
  Which consensus rules a desktop build carries is now recorded in this repo.
- **"Add account" no longer leaves you waiting, or renumbered.** It used to
  make the new wallet active and then register it, with up to three minutes
  allowed for the registration — so the wallet bar showed a new name and
  account number while the address and balance still came from the previous
  wallet, and a registration that hung or timed out left you on a wallet that
  did not exist. A new account is now built in the background and switched to
  only once it exists, with a 45-second limit and a plain message if the
  service does not answer. Reported as "Wallet 5 / Account 8", stuck loading,
  and as a new account showing the previous one's address.
- **An account number is no longer consumed by an attempt that failed.** It was
  spent the moment the number was handed out, so a creation that never finished
  burned it for good — which is why the numbering ran ahead of the wallets ("4
  Wallet 4 / Account 7"). A number that has belonged to a real wallet is still
  never reissued.
- **Cleaning up after a failed account no longer signs you out.** The first
  version of that rollback cleared the active-wallet key for any wallet it tidied
  up, so a failed "Add account" ejected you into a brand-new empty wallet.

### If you run a node, pool or miner

The wallet is only one side of this. Both of these must be upgraded on the same
deadline:

- **Node `zkas-v1.0.11`** — mandatory. At the fork the 5% dev fee ends and
  miners keep the whole subsidy, merge mining moves to the bound `ZKM1` form
  (the legacy `ZKMM` form is refused), and miner rewards accrue in one carried
  slot. A node that has not upgraded splits from the network.
- **Stratum bridge `solo-dual-mode v1.0.12`** — required for the `ZKM1` merge
  mining form.

Do not run node builds of `23767efa` or `1e684932`: they carry other activation
scores and will split.

## 1.0.45

Everything here came from deliberately breaking the wallet: a daemon made to
return 500s, empty bodies, malformed rows and nonsense figures; the network cut
mid-send; two tabs fighting over one wallet; a browser with site data blocked.

### Highlights

- **A wallet switch in another tab could re-target a payment already on the
  Confirm screen.** The sheet kept showing the first wallet's amount and
  recipient while the payment was prepared, signed and broadcast from the
  second. A payment now refuses to proceed if the wallet changed under it.
- **A wallet creation that failed at the last step kept your recovery phrase
  and never showed it** — then became the device master, so the next "Add
  account" built a real, fundable wallet from a phrase you had never seen and
  would never be reminded to write down. A failure now rolls the whole thing
  back.
- **A daemon wrong about being synced could show "0 ZKAS · Ready"** for a funded
  wallet, and that zero was saved as the last confirmed balance, outliving the
  daemon and surviving a reload.
- **A single malformed history row, or an empty response, took down the whole
  wallet** — balance, Send and Receive — not just the History tab.
- **A browser with site data blocked showed an unrecoverable error screen.** The
  wallet now runs with ephemeral storage instead, behaving like a fresh device.
- Removing a wallet left its private messages on the device.

Full detail in
[CHANGELOG.md](https://gitlab.com/zkas-group/zkas-wallet/-/blob/main/CHANGELOG.md).

### Everything else

- History responses are sanitised at the API boundary: a row that cannot be
  understood is dropped rather than repaired, because inventing an amount puts
  a wrong number in a list of payments.
- Release notes lead with highlights and link the full changelog.
- The release script recognises any CI placeholder body, not one literal
  string — v1.0.44 first published with "macOS (Intel) desktop wallet." as its
  entire release page.

## 1.0.44

### Highlights

- **Typing a decimal comma sent ten times the amount.** `1,5` became `15`, in
  both Send and payment requests.
- **A partial send left the full amount in the form**, so one more tap could pay
  160 against a 100 invoice.
- **A wallet switch in another tab could re-target a payment already on the
  Confirm screen**, spending from an account you never chose.
- **A wallet creation that failed at the last step kept your recovery phrase and
  never showed it**, then built real accounts from it.
- **The backup card showed a derived key instead of your recovery phrase** and
  skipped the write-it-down step.
- **Background sync stopped the moment the screen went off** on Android.
- **Chat history is kept on the device** instead of re-downloading a week of it
  on every open, and private messages you sent survive a reload.
- **Your chat blocklist was being published to the relay** while the screen said
  it was private.
- Every new account showed the first account's address; two wallets could end up
  sharing a name.
- A malformed history row, an empty response, or a browser with site data
  blocked could take the whole wallet down.
- After a network change the wallet froze for about a minute before recovering.
- The release script had been deleting the on-device engine before every build.

Full detail below, and in
[CHANGELOG.md](https://gitlab.com/zkas-group/zkas-wallet/-/blob/main/CHANGELOG.md).

### Everything else

The release that came out of a line-by-line audit of the whole app: the money
path, keys and backups, chat, the Android background worker, 24 locales, the
desktop shell, and the screens themselves. Several entries below are fixes to
bugs introduced earlier in this same release cycle; they are kept visible
because they are the ones most worth knowing about.

### Money

- **A decimal comma sent ten times the amount.** Typing `1,5` produced `15` in
  both the Send field and a payment request. The fix had been written earlier
  but lived in a file the app did not import, so it never shipped; the running
  code had its own copy. Separator handling is now correct across eleven
  conventions, including European grouping (`1.234.567`) and Arabic-Indic
  digits.
- **A partial send left the full amount in the form.** After a 100 ZKAS payment
  broadcast 60 and then failed, the field still read 100 and the error named no
  figure — one more tap paid 160 against a 100 invoice. The field now holds the
  remainder and the message states both numbers.
- **Receiving money while a send was pending showed a balance that was too
  low** and refused to spend the difference, for up to two hours. A mining
  wallet could never clear it.
- **A custom fee below the node's floor was shown as the exact total**, and the
  fee field quoted a range 5.5× under the truth.
- Scanning a plain address QR after a request QR kept the previous amount *and*
  memo — a stranger received the earlier invoice number in their note.
- Receive could build a payment QR before the wallet had an address: a request
  that paid nobody, with Copy reporting success having copied nothing.
- "Prove payment" and "Verify a payment" were dead on desktop, showing a raw
  backend string. Three endpoints the app calls were missing from the desktop
  proxy's allowlist.

### Keys, backups and accounts

- **A recovery phrase was stored before anything validated it.** One mistyped
  word left a secret on the device for a wallet that was never created, made
  "Create new wallet" permanently unreachable, and left the phrase in storage
  in the clear.
- **The post-creation backup card showed the derived account key, not the
  recovery phrase** — and the hex shape made it skip the write-it-down quiz
  entirely. People were copying down a key that restores one wallet and no
  other account.
- The backup *file* chose its secret without checking the phrase owns the
  wallet, so it could be encrypted with a phrase that cannot restore the wallet
  it is labelled for.
- The reveal screen could print "Your recovery phrase" above 64 hex characters,
  and its copy button claimed success for a phrase that never reached the
  clipboard.
- **A restore invented accounts and duplicated existing ones.** A device holding
  accounts 0 and 5 restored as 0–5, registering four that never existed.
  Backups now record the real account list.
- **Every new account showed the first account's address** in "Your wallets".
- **Two wallets could end up sharing a name permanently** after a removal.
- A failed "Add account" burned an index silently, so numbering ran ahead of
  reality ("Wallet 4" labelled "Account 6"), and the button itself reported
  nothing when it failed.
- Removing a wallet left its shelved spending key sealed on the device, and
  "Stop watching" did not stop watching — the wallet returned on the next poll,
  now offering Send for a key the device does not hold.
- The app lock could read "On" while protecting nothing on a watch-only device,
  with wallets created afterwards written in the clear.

### Privacy

- **The viewing key could leave over clearnet while the app said Tor was on.**
- **Your chat blocklist was published to the relay**, in cleartext and signed,
  while the screen said "Muting is yours alone". Mutes are local now, and a
  relay can no longer mute people on your device.
- One privacy gate now covers every outbound request, including the embedded
  explorer, which previously loaded from the real IP with Tor enabled.
- Hidden balances stay hidden on the two screens that ignored the setting.
- An irreversible privacy choice was reported backwards in Settings.

### Chat

- **History is kept on the device.** Opening a room used to re-download a week
  of it, and every connect re-decrypted up to 500 gift wraps — the slowest part
  of starting chat was work already done. Rooms and conversations now live in
  IndexedDB and the relay is asked only for what is new. Scrolling back pages
  from the device first.
- Messages you sent in a private conversation were lost on reload; they were
  filed under your own key as a conversation with yourself.
- A message the relay refused showed the delivered tick; the relay's verdict was
  never read. A dropped socket could also mark a delivered message "Not sent",
  and retrying posted it twice.
- **Unread counts.** A message stayed unread after being read; then the fix for
  that let one badly-dated message mark ten minutes of real ones read; and
  leaving a room marked its whole backlog read even if nothing was read.
- Reading history drifted under your eyes as messages arrived, and at one point
  jumped back into older history and disabled paging entirely.
- Tapping an avatar or a name now opens that person's profile.
- A reply could not be cancelled — the jump-to-latest button sat on top of the
  X. With a long draft the same button landed inside the composer.
- A reply and a draft survived a room switch, so a message could be posted to
  the wrong room tagged with another room's message.
- Offline said "Connecting…" for ever, with no retry and a composer inviting a
  message that could not be sent.

### Android

- **Background sync died the moment the screen went off.** The engine runs
  inside the app process, which Android freezes without a foreground component
  — and the service written for exactly that was only ever started while the
  app was open. Leaving the app also now spends one expedited slot to catch up,
  rather than waiting on a periodic job that Doze defers.
- A failed "Route through Tor" start left the wallet unusable and unrecoverable
  from inside the app: every call refused, with no way back.
- A node or Tor change was silently discarded after any reload while reporting
  success.
- Settings claimed auto-consolidation was on in phone mode, where it never ran.
- "Erase this device" left the fingerprint binding behind, so unlock prompts
  succeeded and the app stayed locked.
- The default node is now `seed.zkas.info`, so an address can change without an
  app release. Existing installs on the old hardcoded address migrate; a node
  you chose yourself is left alone.

### Reliability

- **After a network change the wallet froze for about a minute**, then waited to
  recover. Those sockets hang rather than fail, so nothing noticed. Now ~25
  seconds to notice and instant recovery, verified not to cry wolf on 2G.
- A node at its connection limit said "hit a problem while reading the chain",
  which explains nothing. It now says the node is busy and what to do.
- The explorer blanked its whole dashboard on a first visit if one endpoint was
  down, and blamed the server when Tor was the reason.
- Node and mining screens presented a dead supervisor's last readings as live.
- A desktop lock screen that could not reach the daemon sat on "Starting…" for
  ever with no error and no retry.

### Interface

- Escape closed nothing, anywhere — fifteen overlays on web and desktop.
- The Receive QR is drawn rather than rasterised, and a stray bracket that was
  parked in the sheet header (a two-letter CSS class colliding with the boot
  screen) sits on the frame.
- "WALLET SERVICE" was clipped in plain English on every screen; German and
  Russian clipped settings rows mid-word; 320px screens overlapped.
- Tap targets below 44px across the app, including a link present on every
  screen that was 15px tall.
- The motion-reduction setting stopped 4 of 14 animations; it now stops all the
  decorative ones and deliberately leaves spinners running.
- Transaction history showed no year, so payments twelve months apart read
  identically.
- "Copied ✓" appeared when the clipboard had not been touched.
- A transaction the chain had never seen was reported as confirmed.
- Adding a contact for an address already saved silently destroyed its name.

### Translations

- **The audit that gates releases never opened the locale files.** English moved
  on and all 24 translations fell behind with CI green — including a partial-send
  warning that lost both of its amounts in every language but English. The gate
  now fails on a missing key, a dead key, or a placeholder that does not match
  English.

### Build and release

- **The release script deleted the on-device engine before every build** and
  then shipped the result: the Android build treats a missing engine as
  "best-effort" and warns, so a hosted-only app went out looking normal. The
  engine is preserved and the script refuses to publish an APK without it.
- CI runs the tests before building a desktop release.

## 1.0.43

- Five bugs found by audit: false "payment received" notices, a Max amount the
  daemon would reject, lost private messages, leaked keys, and a frozen badge.
- The misplaced balance eye, an unreadable "Copied", and a stretched desktop
  layout.

## 1.0.42

- 46% off the main bundle, and two ungated outbound requests closed.

## 1.0.41

- Your own chat profile moved to where people look for it.

## 1.0.40

- **Chat arrives**: a community room and private messages, inside the wallet,
  translated into all 24 languages and working right-to-left.
- One privacy gate for every outbound request, closing cleartext and seed
  leaks.
- The wallet asks before a link makes the device watch someone else's wallet.
- Gestures that muted people by accident, the unread count, and the message
  menu on tap.
- Send ZKAS directly from a person in chat.
- The chat engine is guarded against the wasm drift that broke 1.0.25.

## 1.0.39

See the release notes for v1.0.39 and its release candidates.
