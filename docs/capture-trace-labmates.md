# Capture Trace on the lab iPhone — guide for labmates

The Capture Trace tab lets you hand an app or a website plus a task to the
dcc agent, which runs it on the lab iPhone (or in a browser on the lab
machine) and shows you every step it took, with screenshots, its reasoning,
and an automated usability reading of the interface.

You run the ODIM app on your own laptop as usual, on the `feature/capture-trace`
branch. The agent's worker runs on d3po; your app sends it the task over the
VPN, and it sends the result back through a small ssh tunnel you keep open.

## You need

1. Your usual local ODIM setup (the repo, `npm install`, your own `.env.local`).
2. A d3po account (if `ssh <netid>@d3po.cs.illinois.edu` refuses you, ask the lab admin).
3. The campus VPN connected.
4. The worker token, from Yasmin, in person or by direct message — never in a channel.

## One-time setup

1. Get the branch:

       git fetch origin
       git checkout feature/capture-trace
       npm install

2. Add three lines to your `.env.local`. Pick your own port between 3301
   and 3399 and use the same number in both places below; if two people
   pick the same one, the second person's tunnel fails and they pick another.

       DCC_DISPATCH_URL=http://d3po.cs.illinois.edu:5050/dispatch
       DCC_AUTH_TOKEN=<the token from Yasmin>
       DCC_CALLBACK_BASE_URL=http://127.0.0.1:33NN

## Each time you use it

1. Connect the VPN.
2. In a terminal, keep this running (your port number in place of 33NN):

       ssh -N -R 33NN:localhost:3000 <netid>@d3po.cs.illinois.edu

3. Start the app (`npm run dev`), open http://localhost:3000, sign in, open **Capture Trace**.
4. Choose the target kind:
   - **iOS app**: paste the app's bundle id (for example `com.aljazeera.mobile`)
     or its App Store link. Free apps that are not on the phone yet are
     installed automatically. Paid apps and apps that need an account will
     not work.
   - **Website**: paste the full URL, starting with `https://`.
5. In the task box, write one sentence saying what the agent should do, for
   example "Open the Sports section and show the latest story". The task is
   not the app id.
6. Submit, then open the request from the list. A phone run takes three to
   ten minutes. The phone runs one task at a time, so a second request waits
   its turn.
7. When it finishes, the page shows the steps with screenshots, the agent's
   reasoning per step, and the **Usability** panel: completion, ease, the
   minimum steps a person would need, obstacles, and issues to fix. The
   panel is an automated first pass, not a finding.

## Apps and tasks to try

All of these are already on the phone, free, and need no account. The first one is the run we validated; the rest are tasks the agent completed in the benchmark, so a failure on them says something about a regression, not the app.

| App | Bundle id | Task |
|---|---|---|
| Al Jazeera | `com.aljazeera.mobile` | Open the Sports section and show the latest story. |
| Audubon Bird Guide | `com.greenmountain.birds` | Find the American Robin in the bird guide and open its page. |
| Next Spaceflight | `com.nextspaceflight.NextSpaceflight` | Find the next upcoming rocket launch in the schedule and open its mission description. |
| Google Earth | `com.google.b612` | Search for Mount Apo and switch to 3D terrain view. |
| NetNewsWire | `com.ranchero.NetNewsWire.iOS` | Tap Add, choose Add Feed, and enter daringfireball.net/feeds/main. |
| Army-Navy Game | `com.sidearm.fanapp.armynavygame` | Open the news feed, scroll to the oldest visible story, and open its full article. |
| My Earthquake Alerts | `com.jrustonapps.My-Earthquake-Alerts` | Open a quake's details on the live map to see which network reported it. |
| Yahoo Weather | `com.yahoo.weather` | Turn on severe weather alerts in settings, then review which alert types you can choose from. |
| Connects: Arts+Culture | `org.bloomberg.connects.Docent` | Search for Denver Art Museum, open its guide, and play any video or audio listed. |
| Philadelphia 76ers | `com.yinzcam.nba.phi` | Open the team calendar, switch to upcoming games, and open the first upcoming home game. |
| Brands For Less | `com.brandsforless.brandsforless` | Search for bodysuit dresses, open a result, and find the free shipping details. |

Any other free app on the phone works too: paste its bundle id or App Store link. Apps with a sign-in wall end as "needs help".

## Rules of the phone

- Do not touch the lab iPhone while a run is going.
- Never sign in to anything on it, and never put credentials in a task.
- One request at a time; the benchmark may also be using the phone, in
  which case your request fails with "the lab phone is busy" — try later.

## If something fails

- "WebDriverAgent is not reachable": the phone's automation runner is down;
  only the admin can restart it. Tell Yasmin.
- "the lab phone is busy / reserved": wait and resubmit.
- "needs help": the agent hit a sign-in wall or a question nobody could
  answer. Pick a task that needs no account.
- "stuck in a cycle": the agent kept alternating between the same screens;
  the step list shows where. Rephrase the task or pick another.
- The request stays "Dispatched" for more than fifteen minutes: your ssh
  tunnel dropped, so the result could not reach you. Restart the tunnel and
  tell Yasmin the request id from the page's URL; the result is on d3po and
  can be re-sent.
- No steps shown: tell Yasmin the request id.

## For the maintainer

The worker is `~/dcc-worker` on d3po in hisa2's account
(`bash ~/dcc-worker/start.sh`, log `~/dcc-worker/worker.log`, token in
`~/dcc-worker/.env.token`), running the dcc build in `~/dcc-next`. It listens
on :5050 for the whole campus network behind the bearer token, posts each
result to the address the dispatching app named (loopback or private only),
and keeps every trace in `~/.dcc/traces/<crawl id>-*`. A result that never
reached a labmate can be re-posted from that folder.
