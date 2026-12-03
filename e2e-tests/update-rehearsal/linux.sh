#!/usr/bin/env bash
# The update rehearsal on Linux, one stage per call:
#
#   linux.sh display          start a screen and a window manager for the app
#   linux.sh install          copy the 1.0.0 AppImage to a folder of its own
#   linux.sh fuse [required]  say whether the AppImage can mount itself
#   linux.sh serve            serve build-1.1.0 with the guide's npx command
#   linux.sh update           Help > About > Check for Updates, Download, Restart
#   linux.sh check            1.1.0 replaced 1.0.0 and runs; the logs agree
#   linux.sh collect          stop everything and print the logs
#
# It follows "Rehearse an update locally" in vignettes/auto-updates.qmd and
# expects the two builds that build.R leaves under $RUNNER_TEMP/update-rehearsal.
# fuse writes what it found to the step's outputs; with "required" it fails
# unless the AppImage can mount itself.
#
# The app cannot be driven by Playwright, since its fuses turn off --inspect.
# Chromium draws the menu bar and GTK the dialogs, so both are driven from
# the keyboard with xdotool, as a person without a mouse would.

set -euo pipefail

stage=${1:?Usage: linux.sh display|install|fuse|serve|update|check|collect}
mode=${2:-}

slug=shinyelectron-update-rehearsal
name='Update Rehearsal'
work="$RUNNER_TEMP/update-rehearsal"
evidence="$work/evidence"
# The AppImage's own folder, which the update rewrites.
installed="$work/installed"
old="$slug-1.0.0-x86_64.AppImage"
new="$slug-1.1.0-x86_64.AppImage"
config="${XDG_CONFIG_HOME:-$HOME/.config}"
# Where the guide says the logs are: ~/.config/<slug>/logs.
guide_logs="$config/$slug/logs"
server_log="$evidence/server.log"
outputs=${GITHUB_OUTPUT:-/dev/null}

export DISPLAY=:99
mkdir -p "$evidence"

say() { printf '%s\n' "$*"; }

screenshot() { scrot --overwrite "$evidence/$1.png" >/dev/null 2>&1 || true; }

fail() {
  say "::error::$*"
  screenshot failure
  exit 1
}

# wait_for SECONDS COMMAND...: try the command every second until it succeeds.
wait_for() {
  local limit=$((SECONDS + $1))
  shift
  until "$@"; do
    ((SECONDS < limit)) || return 1
    sleep 1
  done
}

dist() { printf '%s' "$work/build-$1/electron-app/dist"; }

# The app's log folder. electron-log and the shell both write under the app's
# own folder in ~/.config, which Electron names after the app. The folder
# under the product name is looked at too, so that a wrong guide shows up as
# a wrong folder and not as a missing log.
logs() {
  local folder
  for folder in "$guide_logs" "$config/$name/logs"; do
    if [[ -d $folder ]]; then
      printf '%s' "$folder"
      return
    fi
  done
  printf '%s' "$guide_logs"
}

# log_has TEXT FILE...: whether any of the files holds the text.
log_has() {
  local text=$1
  shift
  grep -qsF -- "$text" "$@"
}

app_log_has() { log_has "$1" "$(logs)"/app-*.log; }

updater_log_has() { log_has "$1" "$(logs)/main.log"; }

show_file() {
  say ''
  say "----- $1"
  shift
  cat "$@" 2>/dev/null || say '(nothing)'
  say '-----'
}

# The processes started from an AppImage file. The AppImage runtime gives
# everything it starts the path of that file as APPIMAGE.
pids_from() {
  local file pid
  for file in /proc/[0-9]*/environ; do
    # Another user's process, or one that has ended, cannot be read. grep
    # reads all of its input, so tr never meets a closed pipe.
    if tr '\0' '\n' 2>/dev/null <"$file" | grep -xF "APPIMAGE=$1" >/dev/null; then
      pid=${file#/proc/}
      printf '%s\n' "${pid%/environ}"
    fi
  done
}

running_from() { [[ -n $(pids_from "$1") ]]; }

not_running_from() { [[ -z $(pids_from "$1") ]]; }

stop_app() {
  local file pid
  for file in "$installed/$old" "$installed/$new"; do
    for pid in $(pids_from "$file"); do
      kill "$pid" 2>/dev/null || true
    done
  done
}

stop_server() {
  if [[ -f $evidence/server.pid ]]; then
    # The server leads a process group of its own.
    kill -- "-$(cat "$evidence/server.pid")" 2>/dev/null || true
    rm -f "$evidence/server.pid"
  fi
}

command_line() { tr '\0' ' ' 2>/dev/null <"/proc/$1/cmdline" | cut -c1-200; }

show_processes() {
  local pid
  for pid in $(pids_from "$1"); do
    say "  process $pid: $(command_line "$pid")"
  done
}

# The process that owns the main window, and where its program lives.
show_window_process() {
  local pid
  pid=$(xdotool getwindowpid "$(main_window)" 2>/dev/null || true)
  [[ -n $pid ]] || return 0
  say "  the window's process $pid: $(command_line "$pid")"
  say "  its program: $(readlink "/proc/$pid/exe" 2>/dev/null || echo unknown)"
}

# ---------------------------------------------------------------------------
# Windows and keys
# ---------------------------------------------------------------------------

# The id of a visible window with exactly this title, or nothing.
window_titled() {
  xdotool search --onlyvisible --name "^$1\$" 2>/dev/null | head -n 1 || true
}

has_window() { [[ -n $(window_titled "$1") ]]; }

no_window() { [[ -z $(window_titled "$1") ]]; }

# The app's main window: the largest visible window of its class. Electron
# names the class after the slug.
main_window() {
  local id best='' area most=0
  for id in $(xdotool search --onlyvisible --class "$slug" 2>/dev/null || true); do
    area=$(xdotool getwindowgeometry --shell "$id" 2>/dev/null |
      awk -F= '/^WIDTH=/ { w = $2 } /^HEIGHT=/ { h = $2 } END { print w * h }') || continue
    if ((${area:-0} > most)); then
      most=$area
      best=$id
    fi
  done
  printf '%s' "$best"
}

has_main_window() { [[ -n $(main_window) ]]; }

show_windows() {
  local id
  say 'Visible windows:'
  for id in $(xdotool search --onlyvisible --name '' 2>/dev/null || true); do
    say "  $id '$(xdotool getwindowname "$id" 2>/dev/null || true)'"
  done
}

activate() { timeout 10 xdotool windowactivate --sync "$1" 2>/dev/null || true; }

# press KEY...: type keys, one after the other, into the active window.
press() {
  xdotool key --delay 250 "$@"
  sleep 1
}

# Help > About from the keyboard. Alt alone moves to the menu bar. Each try
# is a way to reach the bar's last menu and open it, then a way to reach
# that menu's last item and choose it.
open_about() {
  local try main number=0
  for try in 'End Down|Up Return' 'Right Right Right Right Return|Up Return' 'Left space|End Return'; do
    number=$((number + 1))
    main=$(main_window)
    activate "$main"
    # A click in the page, so that the keys go to the app's window.
    xdotool mousemove --window "$main" 600 400 click 1
    sleep 1
    press alt
    # shellcheck disable=SC2086  # the keys are separate words
    press ${try%%|*}
    screenshot "2-help-menu-try-$number"
    # shellcheck disable=SC2086
    press ${try##*|}
    if wait_for 8 has_window "About $name"; then
      say "Opened Help > About with the keys: alt ${try%%|*} ${try##*|}"
      return 0
    fi
    say "No About box after the keys: alt ${try%%|*} ${try##*|}"
    press Escape Escape Escape
  done
  return 1
}

# Check for Updates is the About box's second button, and OK has the focus.
# Each try is a way to move to it and press it.
check_for_updates() {
  local try number=0
  for try in 'Tab space' 'Right space' 'Tab Tab space'; do
    number=$((number + 1))
    has_window "About $name" || open_about || return 1
    activate "$(window_titled "About $name")"
    sleep 1
    screenshot "3-about-try-$number"
    # shellcheck disable=SC2086
    press $try
    if wait_for 30 has_window 'Check for Updates'; then
      say "Chose Check for Updates with the keys: $try"
      return 0
    fi
    say "No answer to Check for Updates after the keys: $try"
    if has_window "About $name"; then
      activate "$(window_titled "About $name")"
      press Escape
    fi
  done
  return 1
}

# ---------------------------------------------------------------------------
# Stages
# ---------------------------------------------------------------------------

start_display() {
  setsid nohup Xvfb "$DISPLAY" -screen 0 1600x1200x24 >"$evidence/xvfb.log" 2>&1 &
  wait_for 30 xdotool getdisplaygeometry >/dev/null 2>&1 || fail 'The screen did not start'
  setsid nohup openbox >"$evidence/openbox.log" 2>&1 &
  sleep 3
  say "Screen $DISPLAY is $(xdotool getdisplaygeometry), with openbox as its window manager."
}

install() {
  local version file
  for version in 1.0.0 1.1.0; do
    say "build-$version/electron-app/dist:"
    ls -l "$(dist "$version")" | sed 's/^/  /'
    # The names the guide gives: <slug>-<version>-x86_64.AppImage beside
    # latest-linux.yml.
    for file in "$slug-$version-x86_64.AppImage" latest-linux.yml; do
      [[ -f $(dist "$version")/$file ]] || fail "The build did not write $(dist "$version")/$file"
    done
  done
  show_file 'build-1.1.0/electron-app/dist/latest-linux.yml, the manifest to be served' "$(dist 1.1.0)/latest-linux.yml"
  # What tells the app where to look. An AppImage has no signature check, so
  # it names no publisher.
  show_file 'resources/app-update.yml of the 1.0.0 build' "$(dist 1.0.0)/linux-unpacked/resources/app-update.yml"

  # "Install": an AppImage is the app, so it gets a folder of its own.
  mkdir -p "$installed"
  cp -p "$(dist 1.0.0)/$old" "$installed/"
  say "$installed:"
  ls -l "$installed" | sed 's/^/  /'
}

# An AppImage mounts itself through FUSE before it starts anything.
fuse() {
  local status=0 answer
  say "FUSE on this machine: $(ldconfig -p | grep -c 'libfuse\.so\.2') of libfuse.so.2, $(ldconfig -p | grep -c 'libfuse3\.so') of libfuse3.so, fusermount: $(command -v fusermount || echo none), fusermount3: $(command -v fusermount3 || echo none)"
  timeout 15 "$installed/$old" --appimage-mount >"$evidence/fuse.log" 2>&1 || status=$?
  show_file "$old --appimage-mount" "$evidence/fuse.log"
  # Mounted, it waits to be stopped, which the time limit does (status 124).
  if ((status == 124)); then
    answer=ok
    say 'The AppImage can mount itself.'
  elif grep -qi 'fuse' "$evidence/fuse.log"; then
    answer=missing
    say "The AppImage cannot mount itself (exit status $status): FUSE is missing."
  else
    answer=failed
    say "The AppImage cannot mount itself (exit status $status), for a reason other than FUSE."
  fi
  echo "fuse=$answer" >>"$outputs"
  if [[ $answer == failed || ($mode == required && $answer != ok) ]]; then
    fail "The AppImage cannot mount itself: $answer"
  fi
}

serve() {
  cd "$work"
  # The guide's command line as it is typed in a shell, in the folder that
  # holds build-1.1.0.
  say "$work\$ $SERVE_COMMAND"
  setsid nohup bash -c "$SERVE_COMMAND" >"$server_log" 2>&1 &
  echo $! >"$evidence/server.pid"
  wait_for 180 curl --silent --fail --output /dev/null http://127.0.0.1:8080/ ||
    { show_file 'What the server has printed' "$server_log"; fail 'The server did not start answering on http://127.0.0.1:8080/'; }
  show_file 'What the server has printed' "$server_log"
  say 'The server answers on http://127.0.0.1:8080/'
}

download_began() {
  local line
  for line in 'Downloading update from' 'Download block maps' 'Download progress' 'has been downloaded' 'Update downloaded'; do
    updater_log_has "$line" && return 0
  done
  return 1
}

update() {
  local before

  # "On Linux, start the AppImage file itself."
  say "Starting $installed/$old"
  setsid nohup "$installed/$old" >"$evidence/app-1.0.0.log" 2>&1 &
  if ! wait_for 120 has_main_window; then
    show_file 'What the app printed' "$evidence/app-1.0.0.log"
    fail 'The AppImage showed no window'
  fi
  say "Its window: '$(xdotool getwindowname "$(main_window)")'"
  show_window_process
  show_processes "$installed/$old"
  # An AppImage cannot hold a setuid sandbox helper, and this system may
  # restrict the user namespaces Chromium's other sandbox needs.
  say "Unprivileged user namespaces: kernel.apparmor_restrict_unprivileged_userns=$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo unset)"

  # A real start: the machine's own R serves the Shiny app.
  if ! wait_for 300 app_log_has 'Server ready on port'; then
    show_file 'What the app printed' "$evidence/app-1.0.0.log"
    fail 'The Shiny app did not start in the AppImage'
  fi
  say "The Shiny app is running in the 1.0.0 AppImage. Its logs are in $(logs)."
  # The check the app makes by itself three seconds after it starts.
  if wait_for 60 updater_log_has 'Found version 1.1.0'; then
    say 'The startup check found 1.1.0.'
  else
    say 'The startup check has not found 1.1.0.'
  fi
  sleep 2
  screenshot 1-app-1.0.0

  # Help > About > Check for Updates
  open_about || { show_windows; fail 'Could not open Help > About from the keyboard'; }
  check_for_updates || { show_windows; fail 'Could not choose Check for Updates in the About box'; }
  activate "$(window_titled 'Check for Updates')"
  sleep 1
  screenshot 4-check-for-updates

  # Download is the default button of "Version 1.1.0 is available". Had the
  # app answered anything else, Return would only close the box and no
  # download would begin.
  press Return
  wait_for 30 download_began ||
    { show_windows; fail 'Return on the Check for Updates box did not start a download, so the box did not offer one'; }
  say 'Chose Download: the updater log shows the download under way.'

  say 'Waiting for the download...'
  if ! wait_for 600 has_window 'Update Ready'; then
    screenshot 5-no-update-ready
    show_windows
    fail 'The app did not ask to restart within ten minutes of Download'
  fi
  sleep 1
  screenshot 5-update-ready

  # Restart is the default button of "Update Ready".
  before=$(pids_from "$installed/$old" | tr '\n' ' ')
  say "The app's processes before Restart: $before"
  activate "$(window_titled 'Update Ready')"
  sleep 1
  date +%s >"$evidence/restart-pressed.txt"
  press Return
  wait_for 30 no_window 'Update Ready' || { show_windows; fail 'Return did not close the Update Ready box'; }
  say 'Restart chosen. The app replaces its AppImage and starts the new one.'
}

check() {
  local line

  # The folder holds the 1.1.0 AppImage, the very file that was built, and
  # the 1.0.0 file is gone.
  wait_for 120 test -f "$installed/$new" || true
  wait_for 60 test ! -e "$installed/$old" || true
  say "$installed:"
  ls -l "$installed" | sed 's/^/  /'
  [[ -f $installed/$new ]] || fail "The update did not put $new in the app's folder"
  [[ ! -e $installed/$old ]] || fail "The update left $old in the app's folder"
  [[ $(find "$installed" -mindepth 1 | wc -l) -eq 1 ]] || fail "The app's folder holds more than the 1.1.0 AppImage"
  sha256sum "$(dist 1.1.0)/$new" "$installed/$new" | sed 's/^/  /'
  cmp "$(dist 1.1.0)/$new" "$installed/$new" || fail 'The installed 1.1.0 AppImage differs from the one that was built'
  say "The folder holds only $new, byte for byte the build that was served."

  # And it is running again: processes started from the new file, with a window.
  if ! wait_for 120 running_from "$installed/$new"; then
    show_windows
    fail 'The app did not start again from the 1.1.0 AppImage'
  fi
  wait_for 120 has_main_window || { show_windows; fail 'The updated app runs but shows no window'; }
  sleep 2
  screenshot 7-app-1.1.0
  say "The app runs again from $new, window '$(xdotool getwindowname "$(main_window)")':"
  show_window_process
  show_processes "$installed/$new"

  # The restarted app says it is 1.1.0, and its own check finds nothing newer.
  wait_for 120 app_log_has 'Version: 1.1.0' ||
    fail 'The restarted app did not log "Version: 1.1.0"'
  wait_for 120 updater_log_has 'Update for version 1.1.0 is not available' ||
    fail 'The restarted app did not check for updates as version 1.1.0'
  say 'The restarted app logs version 1.1.0 and finds no newer update.'

  stop_app
  stop_server

  # The logs are where the guide says.
  say "The app's logs are in $(logs)"
  [[ $(logs) == "$guide_logs" ]] || fail "The guide says the logs are in $guide_logs"

  # The updater's log shows the update found and downloaded.
  for line in 'Found version 1.1.0' 'New version 1.1.0 has been downloaded' 'Update downloaded'; do
    updater_log_has "$line" || fail "The updater log $(logs)/main.log lacks: $line"
    say "The updater log has: $line"
  done

  # The server's log shows the manifest request and the AppImage download.
  for line in '"GET /latest-linux.yml' "\"GET /$new"; do
    log_has "$line" "$server_log" || fail "The server log lacks a request for $line"
    say "The server log has: $line"
  done
}

collect() {
  screenshot 9-at-the-end
  show_windows || true
  stop_app
  stop_server
  show_file 'The server' "$server_log"
  say ''
  say "The app's log folder, $(logs):"
  ls -l "$(logs)" 2>/dev/null | sed 's/^/  /' || true
  show_file "The updater's log, main.log" "$(logs)/main.log"
  show_file "The app's own log" "$(logs)"/app-*.log
  show_file 'What the 1.0.0 AppImage printed' "$evidence/app-1.0.0.log"
  cp -r "$(logs)"/. "$evidence/" 2>/dev/null || true
  say "The app's folder at the end:"
  ls -l "$installed" 2>/dev/null | sed 's/^/  /' || true
}

case $stage in
  display) start_display ;;
  install) install ;;
  fuse) fuse ;;
  serve) serve ;;
  update) update ;;
  check) check ;;
  collect) collect ;;
  *) fail "Unknown stage: $stage" ;;
esac
