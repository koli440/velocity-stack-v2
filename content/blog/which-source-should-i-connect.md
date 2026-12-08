---
title: "Which source should I connect? Getting your rides into Velocity Stack"
date: 2026-12-15T08:00:00Z
summary: Garmin, Wahoo, Intervals.icu, SRM files or Strava? Which connection gives you the most complete ride data, and the best way to bring in your history.
tags: guide, garmin, wahoo, intervals, strava, import
---
Velocity Stack is only as good as the rides it gets. The same session can arrive by several routes, and they are not equal: some deliver the original .fit file with every second of power, cadence and heart rate, some deliver a summary, and some only work from the day you connect. Here is how I would set it up.

## The short answer

1. Connect the platform your bike computer uploads to: **Garmin** or **Wahoo**.
2. Riding indoors on Zwift, MyWhoosh and the like? Add **Intervals.icu**.
3. Bring in your **history** once, with Wahoo or Intervals.icu, a .fit upload or your Strava export.
4. Use **Strava** only when nothing else fits, and not as your only source.

All of it lives on the [Connections](/connections) page, in that order.

## Garmin

If you ride with a Garmin, connect Garmin. Rides come straight from Garmin Connect with their .fit files, and planned workouts go the other way, onto your Garmin calendar.

One thing to know: Garmin only sends activities recorded **after** you connect. Your older rides need one of the history routes below. Step-by-step guide: [Import from Garmin](/import/garmin).

## Wahoo

Riding with a Wahoo ELEMNT? Connect Wahoo. Rides arrive from Wahoo Cloud with their .fit files, you can choose how much history to import, and planned workouts can be sent to your head unit.

## Intervals.icu

Intervals.icu is the bridge for everything else: Zwift, MyWhoosh and other indoor platforms, plus Garmin or Wahoo rides that already reach you there. It delivers the original file and can import your history.

One catch: rides that Intervals.icu itself only received from Strava can't be passed on to other apps. So the platform or device has to sync to Intervals.icu directly.

## SRM and other files

SRM head units have no cloud sync, so copy the .fit files off the unit and import them. The same works for any .fit file from any device: [Import .fit files](/import/fit).

## Strava

Strava connects too, but it is a secondary source here. Strava limits how many riders one app may connect and how much data it may read, so places are limited and a long history arrives slowly. If your device or app can sync to Garmin, Wahoo or Intervals.icu, use that instead and you'll get the original file as well.

Please don't make Strava your only source. We may need to stop offering the Strava connection in the future. If that happens, rides you have already imported stay in Velocity Stack, but new rides would no longer arrive from Strava. Connecting Garmin, Wahoo or Intervals.icu now means nothing changes for you if it does.

Want your Strava history? The quickest way is your own Strava data export. Download the archive from your Strava settings and import it here: [Import your Strava rides](/import/strava). It brings years of rides in at once, and it doesn't need a Strava connection at all, so it also works as your backup. There is more detail in [How to export your Strava data](/blog/export-strava-data).

## If a ride arrives twice

That's fine. When the same ride comes from two sources, Velocity Stack keeps one copy and prefers the one with the original file: a Garmin, Wahoo or Intervals.icu copy replaces a Strava copy. You can connect more than one source without cleaning up afterwards.

Questions or a device that doesn't fit any of this? Tell me through [Feedback](/feedback) and I'll add it.
