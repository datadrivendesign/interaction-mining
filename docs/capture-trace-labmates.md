# Capture Trace on the lab iPhone — guide for labmates

The Capture Trace tab lets you hand an app or a website plus a task to the
dcc agent, which runs it on the lab iPhone (or in a browser on the lab
machine) and shows you every step it took, with screenshots, its reasoning,
and an automated usability reading of the interface.

The shared instance runs on d3po next to the agent. You reach it through an
ssh port-forward, so your browser talks to `localhost:3000`.

## You need

1. A d3po account (ask Hajara or the lab admin if `ssh <netid>@d3po.cs.illinois.edu` refuses you).
2. The campus VPN connected.
3. A lab Google account for sign-in.

## Steps

1. Open a terminal and keep this running while you use the tool:

       ssh -N -L 3000:localhost:3000 <netid>@d3po.cs.illinois.edu

2. In your browser open http://localhost:3000 and sign in with Google.
3. Open **Capture Trace**.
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

## Rules of the phone

- Do not touch the lab iPhone while a run is going.
- Never sign in to anything on it, and never put credentials in a task.
- One request at a time; the benchmark may also be using the phone, in
  which case your request fails with "the lab phone is busy" — try later.

## If something fails

- "WebDriverAgent is not reachable": the phone's automation runner is down;
  only the admin can restart it. Tell Hajara.
- "the lab phone is busy / reserved": wait and resubmit.
- "needs help": the agent hit a sign-in wall or a question nobody could
  answer. Pick a task that needs no account.
- "stuck in a cycle": the agent kept alternating between the same screens;
  the step list shows where. Rephrase the task or pick another.
- No steps shown: tell Hajara the request id from the page's URL.

## For the maintainer

The instance lives in `~/interaction-mining` on d3po (hisa2's account):
`bash ~/interaction-mining/start.sh build` builds, `bash ~/interaction-mining/start.sh`
starts it on :3000 (`pkill -u hisa2 -f "next start"` stops it, log in
`~/interaction-mining/app.log`). Its `.env.local` points the dispatch at the
worker on `127.0.0.1:5050` and the callback at `127.0.0.1:3000`. The worker
is `~/dcc-worker` (`bash ~/dcc-worker/start.sh`), running the dcc build in
`~/dcc-next`. Traces are kept in `~/.dcc/traces/<crawl id>-*` and read from
there by the page.
