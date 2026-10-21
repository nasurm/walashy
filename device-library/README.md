# Device library

Real information about each device, kept as plain files you can edit. The app reads them while it runs.

```
device-library/
  devices.json                 models, storage options, the maker's colours, new prices in Saudi Arabia
  images/
    Apple/
      iPhone 17 Pro/
        Cosmic Orange.jpg      one photo per colour (the file name is the colour)
        Silver/                or a folder per colour with several angles:
          front.jpg              front.jpg is the cover, then back, left, right, screen-on
          back.jpg
        default.jpg            used when there's no photo for the chosen colour
    Samsung/
      Galaxy S26 Ultra/
    laptops/                   laptops go one level deeper: images/laptops/<Brand>/<Model>/
```

## Adding photos

1. Find the folder: `images/<Brand>/<Model>/`. The names match `devices.json`. Run `npm run device-folders`
   to create a folder for every model listed there.
2. Drop the photo in and name it after the colour, in English or Arabic: `Desert Titanium.jpg`,
   `natural-titanium.png` or `تيتانيوم صحراوي.webp` all work. Case, spaces and dashes don't matter.
   JPG, PNG, WebP and AVIF are accepted. Use a plain light background and at least 1000 px.
3. Optional: `default.jpg` in the model folder is used for any colour without its own photo. A model folder
   holding a single photo, whatever its name, also counts as the default.

Where the photos appear:

- **Sell form:** when a seller picks a colour, the photo for that colour is shown under the colour choices.
- **Demo listings:** run `npm run seed:photos` (or `npm run seed:photos:docker` with Docker). Every seeded
  listing whose model and colour has a photo uses it; the rest keep the drawn pictures.
- Real sellers' listings always show the seller's own photos. Stock photos never stand in for them,
  so buyers see the actual phone they're buying.

Only use photos you have the right to use (your own, or press images the maker allows resellers to use).

## devices.json

```json
"Apple": {
  "iPhone 17": {
    "storage": [256, 512],                        // GB; 1024 = 1 TB
    "prices": { "256": 4299, "512": 5299 },        // SAR, current new price in Saudi Arabia
    "source": "apple.com/sa-en, 2026-10-14",       // where the prices came from
    "colors": [ { "en": "Lavender", "ar": "لافندر", "hex": "#d9cde6" } ]
  }
}
```

(JSON has no comments; the ones above are for explanation only.)

- **colors:** the colours the maker sells this model in. Sellers must pick one of them, so keep the list
  complete. Leave `colors` out when you aren't sure, and sellers type the colour freely instead.
- **prices:** the current price of a new, sealed unit in Saudi Arabia (official store, or a major retailer's
  regular price, not a temporary sale). Leave a storage out when the model is no longer sold new: the app
  then shows no "price new" and no saving for it, rather than an out-of-date figure.
- Prices set by staff in Admin → Operations → Products always win; the library never overwrites them.
- Changes are picked up within a minute (colours) and ten minutes (prices), or at the next restart.

### Where the prices came from (checked 2026-10-14)

- Apple: the official Saudi store, apple.com/sa-en (iPhone Duo, 18 Pro, 18 Pro Max, Air, 17, 17e, 16).
  iPhone 17 Pro and 17 Pro Max are no longer on Apple's store; their prices are Jarir's regular prices.
  iPhone 15 is Jarir's price.
- Samsung: Jarir's regular (not sale) prices for the S26, S25 and A series and the Z Fold7;
  samsung.com/sa_en for the Z Fold8 and Z Fold8 Ultra.
- Not priced: models no longer sold new, and models whose Saudi price couldn't be confirmed
  (Z Flip8, Google, OnePlus, Xiaomi, Huawei, Honor). Add them when you have a reliable figure.
