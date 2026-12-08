# Troubleshooting for App Users

This guide is for anyone using an app built with shinyelectron. It shows
the screens an app can put in front of you, what each one means, and
what to try. If you build apps, see [Troubleshooting for
Developers](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/troubleshooting.md).

## The error screen

When an app cannot start, or its window stops, it shows this screen.

![Anatomy of the error screen in a packaged shinyelectron app. On the
left, a window titled My Dashboard shows a red circle with a white
cross, the title Application crashed, the message R process exited
unexpectedly (code 1), a Hide details link, an open pink details panel
with the R output Error in library(DT): there is no package called DT,
Execution halted, and two buttons, Retry and Quit. Numbered badges mark
five parts, explained on the right. 1, Title: which of four things went
wrong, one of Failed to start, Application crashed, Package installation
failed, or The window stopped unexpectedly. 2, Message: the cause, in
plain words. 3, Show details: the R or Python output; copy it for the
developer. 4, Retry: starts the app's server again. 5, Quit: closes the
app. A note at the bottom says developers can replace this screen with
lifecycle.custom_error_html, so an app may show its own design
instead.](../reference/figures/error-screen-anatomy.svg)![Anatomy of the
error screen in a packaged shinyelectron app. On the left, a window
titled My Dashboard shows a red circle with a white cross, the title
Application crashed, the message R process exited unexpectedly (code 1),
a Hide details link, an open pink details panel with the R output Error
in library(DT): there is no package called DT, Execution halted, and two
buttons, Retry and Quit. Numbered badges mark five parts, explained on
the right. 1, Title: which of four things went wrong, one of Failed to
start, Application crashed, Package installation failed, or The window
stopped unexpectedly. 2, Message: the cause, in plain words. 3, Show
details: the R or Python output; copy it for the developer. 4, Retry:
starts the app's server again. 5, Quit: closes the app. A note at the
bottom says developers can replace this screen with
lifecycle.custom_error_html, so an app may show its own design
instead.](../reference/figures/error-screen-anatomy-dark.svg)

The error screen after a missing package stopped R, with its details
open. The numbers match the list below.

1.  **Title.** One of four, each with a section below: [Failed to
    start](#failed-to-start), [Application
    crashed](#application-crashed), [Package installation
    failed](#package-installation-failed), and [The window stopped
    unexpectedly](#the-window-stopped-unexpectedly).
2.  **Message.** The cause in a sentence.
3.  **Show details.** The last lines R or Python printed. Send these to
    the developer. Some errors have none.
4.  **Retry.** Starts the app’s server again.
5.  **Quit.** Closes the app.

Some apps replace this error screen with their own design. The log still
records the cause (see [What to send the
developer](#what-to-send-the-developer)).

Which title you see depends on how far the app got.

![What happens when an app opens, in five steps, and the error title
each step can show. 1, Get R or Python, on this computer or downloaded
once. If it fails: Failed to start. Common causes: no internet, R too
old, Docker not running. 2, Install packages, for some apps, once, maybe
after the Packages Required screen. If it fails: Package installation
failed. Common causes: no internet or a proxy, folder not writable. 3,
Start the app, where R or Python runs the app's code. If it fails:
Application crashed, or Failed to start. Common causes: a missing
package, an error in the app, R not found. 4, Wait until ready, up to
180 seconds by default. If it fails: Failed to start. Common cause: a
slow or busy computer. 5, Show the window, at start or while you use the
app. If it fails: The window stopped unexpectedly. Common causes: out of
memory, graphics driver. Footer: container apps look for Docker or
Podman in step 1 and start a container in step 3. If a container app
crashes as it starts, it shows Failed to start at
once.](../reference/figures/app-startup-steps.svg)![What happens when an
app opens, in five steps, and the error title each step can show. 1, Get
R or Python, on this computer or downloaded once. If it fails: Failed to
start. Common causes: no internet, R too old, Docker not running. 2,
Install packages, for some apps, once, maybe after the Packages Required
screen. If it fails: Package installation failed. Common causes: no
internet or a proxy, folder not writable. 3, Start the app, where R or
Python runs the app's code. If it fails: Application crashed, or Failed
to start. Common causes: a missing package, an error in the app, R not
found. 4, Wait until ready, up to 180 seconds by default. If it fails:
Failed to start. Common cause: a slow or busy computer. 5, Show the
window, at start or while you use the app. If it fails: The window
stopped unexpectedly. Common causes: out of memory, graphics driver.
Footer: container apps look for Docker or Podman in step 1 and start a
container in step 3. If a container app crashes as it starts, it shows
Failed to start at
once.](../reference/figures/app-startup-steps-dark.svg)

The five steps an app takes when it opens. Each card shows the title the
error screen uses if that step fails.

## Failed to start

The app could not get R, Python, or its container running.

### While finding R, Python or Docker

- `Failed to set up R runtime: <reason>`  
  The R download the app makes on first launch failed. With no internet,
  the reason is `No internet connection for runtime download`, and the
  log also records
  `This app needs to download R on first launch but no internet connection was detected.`
  Other reasons include `Download failed with status <code>`,
  `Download stalled: no data for 60 seconds`, and a full disk. A
  download that stalls, loses its connection or meets a server error
  (status 500 or above) gets up to three tries in all, each new try
  shown on the progress screen, so those reasons end in
  `(tried 3 times)`. A download the server refuses, such as status 404,
  is not tried again. **What to try:** Connect and click Retry; later
  launches reuse the download. On a work network, ask your IT team or
  the developer. If the reason is `Download integrity check failed.`,
  the file did not match the developer’s: do not retry on a network you
  do not trust, and tell the developer.

- `This app requires R 4.4.0 or newer, but the R found on your system is <version>.`  
  **What to try:** Install a current R from <https://www.r-project.org>,
  then reopen the app.

- `Neither Docker nor Podman was found.`  
  This app runs in a container. **What to try:** Install [Docker
  Desktop](https://docs.docker.com/get-started/get-docker/) or
  [Podman](https://podman.io/getting-started/installation), then click
  Retry.

- `Cannot connect to Docker.` or `Cannot connect to Podman.`  
  The engine is installed but not running. **What to try:** Start Docker
  Desktop, or run `podman machine start`, then click Retry.

- `Failed to run docker: <reason>` or `Failed to run podman: <reason>`  
  The engine’s command could not run at all. **What to try:** Check that
  `docker --version` or `podman --version` works in a terminal, restart
  the engine, then click Retry.

### While getting the container image

A container app builds its image the first time it opens and after an
update that changes its packages; an app the developer set up with a
ready-made image downloads (pulls) it instead. Each message below is
followed by the last lines of the error, and Show details holds all of
it.

- `The container image could not be built.`  
  Building usually needs the internet, to download the base image and
  the app’s packages. **What to try:** Connect to the internet, check
  that Docker or Podman is running and has free disk space, then click
  Retry. If it fails again, send the whole message and Show details to
  the developer.

- `The container image could not be pulled.`  
  Docker or Podman could not download the image. The lines after the
  message say what the image’s registry answered. **What to try:**
  Connect to the internet and click Retry. On a work network, ask your
  IT team or the developer. If the registry answered
  `pull access denied` or `not found`, the image needs a sign-in or does
  not exist: send the message to the developer.

- `The container image could not be found, and the app has no Dockerfile to build it from.`  
  The app was installed without the files to build its image. **What to
  try:** Send the message to the developer.

- `The files the container image is built from could not be read.`  
  Part of the app’s installed files could not be read. **What to try:**
  Install the app again. If that does not help, send the message to the
  developer.

### While starting the app

- `Failed to start Rscript: <reason>` followed by
  `Is R installed and Rscript on your PATH?`  
  The app could not find or run the R on your computer. **What to try:**
  Install R. On Windows, see also [R not on
  `PATH`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/troubleshooting.html#r-not-on-path-windows)
  in the developer guide.

- `R exited before the Shiny server was ready.`  
  R finished without an error before the app was up, for example because
  the app called [`quit()`](https://rdrr.io/r/base/quit.html). If R
  stopped with an error, the title is [Application
  crashed](#application-crashed) instead. **What to try:** Send Show
  details to the developer.

- `Failed to start container (exit code <n>)`  
  The engine would not start the container. Its reason follows on the
  `Error:` line. **What to try:** Send the whole message to the
  developer.

- `Could not determine the container host port`  
  **What to try:** Click Retry. If it happens again, restart Docker or
  Podman.

- `The container stopped before the Shiny server was ready (exit code <n>).`  
  The container ended before the app was up, for example because the app
  has an error or needs a package its image lacks. The last lines of the
  container’s log follow, and Show details holds the whole log. **What
  to try:** Send the whole message to the developer.

### While waiting for the app

`<N>` is 180 unless the developer changed it.

- `R Shiny server failed to start within <N> seconds.`  
  R kept running, but the app never answered. A first launch can be
  slow. **What to try:** Click Retry. If it happens again, send Show
  details to the developer.

- `Container server failed to start within <N> seconds.`  
  **What to try:** Send Show details, which holds the container’s log,
  to the developer.

A container message can end with
`This version of the app could not build its container image, so the image built before was used.`
and the last lines of the build’s error; Show details holds all of it.
The update of the app needed a new image, that build failed, for example
offline, and the app tried the image it built before, which may lack
packages this version needs. **What to try:** Connect to the internet
and click Retry, which builds the image again. If it fails again, send
the whole message and Show details to the developer.

A container message can also end with
`The container engine could not say which files the container image was built from, so the image was used as it is. It may be out of date.`
and what the engine said. Docker or Podman did not answer as the app
checked its image. **What to try:** Restart Docker or Podman and click
Retry. If it fails again, send the whole message to the developer.

### At any time

- `Internal error handling action: <reason>`  
  Something in the app went wrong while handling a click. **What to
  try:** Quit, open the app again, and send the message to the
  developer.

Python apps show the same messages with Python in place of R, such as
`Failed to start Python: <reason>` followed by
`Is Python installed and on your PATH?`, and need Python 3.9.0 or newer.

## Application crashed

R or Python stopped with an error, usually while the app starts, and
most often because a package is missing.

    R process exited unexpectedly (code 1)
    R process exited unexpectedly (signal SIGKILL)

A `code` means R stopped with an error. Show details names the problem,
such as `there is no package called 'DT'`, and usually ends with
`Execution halted`. A `signal` means the system stopped R: `SIGKILL`
often means it ran out of memory, and `SIGSEGV` that a package crashed.
Python apps read `Python process exited unexpectedly`.

Click Retry. If it stops the same way, send Show details to the
developer.

If R or Python stops while you use the app, this screen does not appear:
the page greys out and stops responding. Quit and reopen the app, and
send the developer the log line
`[lifecycle] server_crashed: R process exited unexpectedly (<code or signal>)`
and what you were doing. For a container app the line reads
`[lifecycle] server_crashed: The app's container stopped unexpectedly (exit code <n>).`,
and the lines the container printed before it stopped, each starting
with `[app]`, are just above it in the log.

## Package installation failed

Some apps install packages the first time they open (see [Packages
Required](#packages-required)). R apps name the package that failed;
Python apps report the output of `pip`:

    Failed to install <package>: <reason>
    Failed to install packages: <detail>

- **No internet, or a proxy blocks the package repository.** Connect and
  click Retry.
- **The library folder cannot be written to.** If the app asked where to
  install, it remembers your answer, so Retry uses the same folder. To
  choose again, quit, delete
  `.shinyelectron/apps/<app>/preferences.json` in your home folder, and
  reopen the app. Otherwise, tell the developer.
- **A reason that mentions `ENOENT`.** R or Python is not installed.
  Install it, or ask the developer for a build that includes it.
- **A missing system library (Linux).** Install the libraries the
  Packages Required screen listed, then click Retry.
- **`These will not be installed`, after a package that
  `may need compilation of C/C++/Fortran`.** That package has code to
  compile and no ready-made build for this computer yet, and the app
  does not compile packages. Click Retry once its repository has one, or
  send the message to the developer.
- **`Bioconductor has no release for R <version>`.** Some of the app’s
  packages come from Bioconductor, whose list of releases has none for
  the R on this computer. That usually means this R is newer than any
  Bioconductor release, as a development version of R is. Install an R
  version that Bioconductor supports, such as the current release from
  <https://www.r-project.org>, then reopen the app.

## The window stopped unexpectedly

The part of the app that draws the window stopped, for example because
the page ran out of memory or the graphics driver failed. The message
gives the reason, such as `Reason: crashed` or `Reason: oom` (out of
memory), and the log records `[renderer] process gone: <reason>`. The R
or Python server usually keeps running.

Click Retry. The page reloads from the running server, or the server
restarts if it does not answer within two seconds. If the window keeps
stopping with `Reason: oom`, tell the developer: the page is drawing too
much at once. If even the error screen cannot load, the window stays
blank and the log records
`[renderer] The recovery screen could not be shown`. Quit and reopen the
app.

## Packages Required

Some apps ask before installing the packages they need. This screen
lists them and asks where to put them:

- **System library (R default)**: R’s usual library, shared with your
  other R work.
- **App-local library**: a folder only this app uses. Pick it when you
  cannot write to the system library.
- **Custom path…**: a folder you type in.

Click **Install**, or **Skip** to start without them. After Skip, the
app may stop with [Application crashed](#application-crashed).

On Linux, a yellow box headed `System libraries may be needed` gives a
command such as `sudo apt install libcurl4-openssl-dev`. Run it in a
terminal before clicking Install. It asks for your administrator
password.

## Your computer blocked the app

macOS and Windows warn before opening an app they cannot trace to a
signed developer. The warning does not mean the app is harmful. Open it
only if you trust where it came from.

![What macOS and Windows show when a person opens an app that is not
signed, and how to get past each. Left column, macOS 15 and later: a
dialog with an app icon and the title My App Not Opened, the text Apple
could not verify My App is free of malware that may harm your Mac or
compromise your privacy, and two buttons, Done and Move to Trash. Steps
beneath: 1, click Done. 2, open System Settings, then Privacy and
Security. 3, under Security, click Open Anyway. 4, enter your password,
then click Open Anyway. Or, in Terminal, run xattr -dr
com.apple.quarantine followed by the quoted path /Applications/My
App.app. Right column, Windows: a blue panel titled Windows protected
your PC, with the text Microsoft Defender SmartScreen prevented an
unrecognized app from starting. Running this app might put your PC at
risk, and a More info link. After More info, the panel shows App:
MyApp-Setup-1.0.0.exe, Publisher: Unknown publisher, and the buttons Run
anyway and Don't run. Steps beneath: 1, click More info. 2, check the
app name is the one you expected. 3, click Run anyway. Footer: only do
this for an app from someone you trust; a developer avoids these screens
by signing the app, and notarizing it on
macOS.](../reference/figures/os-block-dialogs.svg)![What macOS and
Windows show when a person opens an app that is not signed, and how to
get past each. Left column, macOS 15 and later: a dialog with an app
icon and the title My App Not Opened, the text Apple could not verify My
App is free of malware that may harm your Mac or compromise your
privacy, and two buttons, Done and Move to Trash. Steps beneath: 1,
click Done. 2, open System Settings, then Privacy and Security. 3, under
Security, click Open Anyway. 4, enter your password, then click Open
Anyway. Or, in Terminal, run xattr -dr com.apple.quarantine followed by
the quoted path /Applications/My App.app. Right column, Windows: a blue
panel titled Windows protected your PC, with the text Microsoft Defender
SmartScreen prevented an unrecognized app from starting. Running this
app might put your PC at risk, and a More info link. After More info,
the panel shows App: MyApp-Setup-1.0.0.exe, Publisher: Unknown
publisher, and the buttons Run anyway and Don't run. Steps beneath: 1,
click More info. 2, check the app name is the one you expected. 3, click
Run anyway. Footer: only do this for an app from someone you trust; a
developer avoids these screens by signing the app, and notarizing it on
macOS.](../reference/figures/os-block-dialogs-dark.svg)

The dialogs macOS 15 and Windows show for an unsigned app, with the
steps past each. On macOS, the Terminal command works on any version.

### macOS

Check your version under Apple menu \> About This Mac.

- **macOS 15 (Sequoia) and later.** Follow the figure. The Open Anyway
  button stays for about an hour after the blocked attempt.

- **macOS 13 and 14.** The dialog reads
  `"My App" cannot be opened because the developer cannot be verified.`,
  or, for a signed app that was not notarized,
  `"My App" can't be opened because Apple cannot check it for malicious software.`
  Control-click the app in Finder, choose Open, then click Open. The
  Open Anyway route works too.

- **Any version, or when macOS says the app
  `is damaged and can't be opened`.** Run this in Terminal with the path
  to your copy of the app. It removes the quarantine mark macOS adds to
  downloads and changes nothing else. A “damaged” app has no Open Anyway
  button, so this is the only route.

  ``` bash
  xattr -dr com.apple.quarantine "/Applications/My App.app"
  ```

  Then open the app as usual.

### Windows

Follow the figure: More info, check the app name, then Run anyway.
`Publisher: Unknown publisher` means the installer is not signed.

Developers: signing your app, and notarizing it on macOS, removes these
warnings. See
[Signing](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/troubleshooting.html#signing)
in the developer guide.

## Other things you might notice

### Opening the app again does not open a second window

The app allows one copy per user, to protect its profile folder. Opening
it again brings the open window forward and prints
`<app name> is already running.` To compare two versions side by side,
close the first copy and give the second its own profile folder with
`--user-data-dir=<folder>`.

### A link opened in my browser

Links to other sites and `mailto:` addresses open in your default
browser, so the app is never replaced by a page it does not control.
Developers can embed outside content in an `<iframe>`.

### A `tel:` or app link does nothing

The app hands only `http:`, `https:`, and `mailto:` addresses to the
system and blocks the rest, such as `tel:` or `myapp://open`. Copy the
number or address instead. The log records
`Blocked navigation to <address>` or
`Blocked a new window for <address>`.

### The app feels slow

Open Help \> Resource Usage. It shows the CPU and memory of the App
window and of the R or Python server or container, refreshed every 2
seconds. 100 % CPU is one full core, so work on several cores reads
above 100 %.

- A busy **App window** points at the page, often a very large table or
  plot.
- A busy **server** points at the app’s R or Python code.
- **Memory that keeps growing** means the app holds data it no longer
  needs.
- **not running** means the server is starting, installing packages, or
  has stopped.
- **unavailable** means usage could not be measured. The log records
  `[usage] Could not read resource usage: <reason>`.

A shinylive app has no server row. Send what you see to the developer.

### The app does not open on an older Mac

Apps built with shinyelectron need macOS 13 (Ventura) or newer. Update
macOS to version 13 or later.

## What to send the developer

When you report a problem, include:

1.  The title and message from the error screen.
2.  The text under Show details. Select it and copy it.
3.  The app’s log files. Help \> View Logs opens the folder that holds
    them.
4.  The app’s version (Help \> About, or About in the app menu on
    macOS), and your operating system and its version.
5.  What you were doing when it happened.
