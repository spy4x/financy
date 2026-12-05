# Pursekin's iOS app

The iOS app in `apps/ios` is Seed's Capacitor wrapper, branded as Pursekin. Building it, testing it
on an iPhone and publishing it on the App Store are in [docs/ios.md](../ios.md), which syncs from
Seed; its section "Make it the product's app" lists every file that makes the app a product's.
This page holds only what makes the app Pursekin's.

| What                | Value                                                                        |
| ------------------- | ---------------------------------------------------------------------------- |
| Bundle id           | `com.pursekin.app`                                                           |
| Name under the icon | `Pursekin`                                                                   |
| Address it opens    | `https://app.pursekin.com`                                                   |
| App-Bound Domains   | `app.pursekin.com` and `localhost`, in `WKAppBoundDomains` of `Info.plist`   |
| Icon background     | `#1853C6`, Pursekin's brand blue, the square of the logo                     |
| Splash background   | `#f3f4f6`, the SPA manifest's `background_color` (`apps/spa/vite.config.ts`) |

**The bundle id is permanent.** App Store Connect never lets an app change its bundle id after the
first upload. The app uses the id of its final name, the same as the Android app's id.

## Icon and splash

The icon and the splash screens are made from Pursekin's logo, `apps/spa/public/favicon.svg`: a blue
rounded square with a white wallet. The icon must be opaque with square corners, because iOS rounds
them itself. So it is the white wallet alone, drawn the size it has in the logo, on a square filled
with the logo's blue: it looks like the Android launcher icon without the transparent corners.

To regenerate them after the logo changes, run this from the repository root with ImageMagick 7:

```bash
logo=apps/spa/public/favicon.svg
assets=apps/ios/ios/App/App/Assets.xcassets
png=(-strip -define png:exclude-chunks=date,time)
# The wallet alone (the logo without its square), as large as the logo is in the icon.
sed '/<rect/d' "$logo" | magick -size 1024x1024 xc:'#1853C6' \( -background none -density 3072 \
  svg:- -resize 1024x1024 \) -gravity center -composite -alpha off "${png[@]}" \
  "$assets/AppIcon.appiconset/AppIcon-512@2x.png"
# The logo centred on the splash, a quarter of its 2732 px side wide.
for p in "$assets"/Splash.imageset/splash-2732x2732*.png; do
  magick -size 2732x2732 xc:'#f3f4f6' \( -background none -density 2049 "$logo" \
    -resize 683x683 \) -gravity center -composite "${png[@]}" "$p"
done
```

## Next steps

The App Store listing's texts and screenshots (spy4x/pursekin#500), then the owner's Apple
Developer Program membership and the first upload (spy4x/pursekin#501).
