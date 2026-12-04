# Pursekin's Android app

The Android app in `apps/android` is Seed's Capacitor wrapper, branded as Pursekin. Building it,
testing it on a phone and publishing it on Google Play are in [docs/android.md](../android.md),
which syncs from Seed; this page holds only what makes the app Pursekin's. The store listing, the
data safety and content rating answers and the listing's pictures are in
[google-play.md](google-play.md).

| What                | Value                                                                          |
| ------------------- | ------------------------------------------------------------------------------ |
| App id              | `com.pursekin.app`                                                             |
| Name under the icon | `Pursekin`                                                                      |
| Address it opens    | `https://app.pursekin.com`                                                      |
| Icon background     | `#1853C6`, Pursekin's brand blue, in `res/values/ic_launcher_background.xml`    |
| Splash background   | `#f3f4f6`, the SPA manifest's `background_color` (`apps/spa/vite.config.ts`)   |

**Why the id is Pursekin's.** Google Play never lets an app change its id after the first upload,
and Pursekin is to be renamed Pursekin. The app starts with the id of its final name, so the rename
changes only the name and the address (spy4x/pursekin#112).

The `namespace` in `app/build.gradle` and the Java package of `MainActivity` stay Seed's
`com.seedsaas.app`: they are internal names, and keeping them lets later Seed syncs apply cleanly.

## Icon and splash

Every launcher icon and splash screen is made from Pursekin's logo, `apps/spa/public/favicon.svg`:
a blue rounded square with a white wallet. The adaptive icon (Android 8 and later,
`mipmap-anydpi-v26/`) layers the white wallet alone, `ic_launcher_foreground.png`, over the colour
`ic_launcher_background`. In that 108-unit layer the logo is drawn 72 units wide, so the wallet
stays inside the 66-unit circle every launcher shows. Older Android shows `ic_launcher.png` or the
circular `ic_launcher_round.png`.

To regenerate them after the logo changes, run this from the repository root with ImageMagick 7:

```bash
logo=apps/spa/public/favicon.svg
res=apps/android/android/app/src/main/res
png=(-strip -define png:exclude-chunks=date,time)
# The logo at $1 pixels square, transparent around it. The SVG is 32 px at 96 dpi.
draw() { magick -background none -density $((3 * $1)) "${2:-$logo}" -resize "$1x$1" "${@:3}"; }
for d in mdpi:48 hdpi:72 xhdpi:96 xxhdpi:144 xxxhdpi:192; do
  dpi=${d%:*} s=${d#*:} f=$((s * 9 / 4))
  draw $s "$logo" "${png[@]}" "$res/mipmap-$dpi/ic_launcher.png"
  draw $s "$logo" \( -size "${s}x$s" xc:none -fill white -draw "circle $((s / 2)),$((s / 2)) $((s / 2)),0" \) \
    -compose DstIn -composite "${png[@]}" "$res/mipmap-$dpi/ic_launcher_round.png"
  # The wallet alone: the logo without its square, 72/108 of the layer, centred.
  sed '/<rect/d' "$logo" | draw $((f * 2 / 3)) svg:- -gravity center -extent "${f}x$f" "${png[@]}" \
    "$res/mipmap-$dpi/ic_launcher_foreground.png"
done
for p in "$res"/drawable*/splash.png; do
  size=$(magick identify -format '%wx%h' "$p") w=${size%x*} h=${size#*x}
  short=$((w < h ? w : h))
  magick -size "$size" xc:'#f3f4f6' \( -background none -density $((3 * short / 4)) "$logo" \
    -resize "$((short / 4))x$((short / 4))" \) -gravity center -composite "${png[@]}" "$p"
done
```

Each splash keeps its current size and shows the logo centred, a quarter of its shorter side wide.
