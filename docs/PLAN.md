# Build plan

Items marked [NEW] are suggested additions. Delete any you do not want before starting.

## Brand theme (ATCROCHET, applies site-wide)
- Name: ATCROCHET.
- Colors: Warm cream background (#FFFAEB), espresso/toffee brown text & outlines (#4E2C13), dusty rose/strawberry pink accents (#FFD0DB), mint macaron secondary (#BFD8B8), deep olive green headers (~#3A4228). Never use pure black (#000000) anywhere in CSS, SVGs, borders, or shadows.
- Typography: Chunky retro bubble/display font for main headers (Fredoka), loopy handwritten script for short accents (Pacifico), clean retro sans for body (Nunito). Add small sparkle/star symbols around titles (static or gentle non-flashing motion only). Fonts are self-hosted locally with their OFL licenses.
- Patterns: Soft pastel polka dots, vertical pink/cream stripes, wavy/scalloped section dividers, cream paper cards with thin brown borders.
- Illustrations: Hand-drawn doodle line art (flowers, ribbon bows, crochet loops, coffee cups) with thick #4E2C13 outlines and flat pastel fills, plus tiny stars and hearts as sticker motifs. Decorative only (aria-hidden), never presented as product photos.
- Layout: Menu-style sections with handwritten colored headers, scrapbook/collage feel, warm and friendly boutique vibe, mobile screens first.
- Theme vs. catalog: Brand hex colors style the UI only. Flower types, flower colors, wrapping colors, ribbon options, and all prices still come only from data/catalog.json (AGENTS.md).
- Contrast rule: Use brown (#4E2C13) text on pink (#FFD0DB), mint (#BFD8B8), and cream (#FFFAEB); use cream text on olive (#3A4228). Never put pastel pink text on cream for readable text.

## Phase 0: Setup
- Create the Express server, SQLite database, folder structure, .env.example and .gitignore.
- Create a shared layout with navigation and a basic homepage.
- Done when: the site runs locally with one command.

## Phase 1: Bouquet customizer and orders
- Apply the ATCROCHET brand theme to the shared header/navigation/footer, homepage, customizer, live summary, order form, and order confirmation (rebranding the existing Phase 0 layout/homepage).
- Customizer lives at /customize; the Customizer nav label becomes a real link. Homepage gets an ATCROCHET hero and a clear link to /customize (no Phase 2+ sections added to homepage).
- Customize: flower types, flower colors, quantity per flower color (all from data/catalog.json), one wrapping color, one ribbon type. Wrapping and ribbon costs are each added once.
- Live total = sum of (flower unit price x quantity) + wrapping cost + ribbon cost, shown as an itemized boutique menu/receipt card. Order form stays at the bottom of the customizer page.
- Order form: name, one combined field for phone number or social handle, date needed, optional note.
- The server validates all input, re-reads and recalculates prices from data/catalog.json, and saves the order plus its item/price snapshots to SQLite in one transaction (default status "new").
- Optional gift card message (up to 200 characters).
- Show the earliest possible delivery date using lead_time_days from data/catalog.json (calendar days in Asia/Kathmandu shop timezone), enforced on client and server.
- After ordering, show an order code and a link that reopens the same bouquet design. The link contains only bouquet design parameters (never customer contact, date, note, or gift card text); reopened designs use current catalog prices.
- Done when: totals are correct on client and server, a valid order appears in the SQLite database, invalid/tampered orders are rejected, the reopen link restores the same design, and the pages follow the ATCROCHET brand rules on mobile and desktop.

Note: Initial prices, wrapping/ribbon costs, lead_time_days, and the Organza ribbon in data/catalog.json are explicitly marked dummy placeholders until real shop values are supplied.

## Phase 2: Interactive virtual bouquet preview (2D)
- Add a stylized 2D SVG bouquet preview at the top of the Live summary card on /customize, using plain JavaScript and the ATCROCHET doodle style (brown outlines, flat pastel fills, no pure black).
- Arrange stems in a spiral using the Golden Angle (137.5 degrees) so the bouquet fills out naturally as stem count grows; layout is deterministic so reopened design links show the same bouquet.
- Draw distinct hand-drawn Rose and Tulip heads plus a generic doodle bloom for any future flower type. Flower heads use the chosen flower color, the wrapping cone uses the chosen wrapping color, and a bow at the neck reflects the chosen ribbon. All option names and colors still come only from data/catalog.json (reusing the existing swatch color map).
- Update live when stem count, flower type or color, wrapping color, or ribbon changes, including designs opened from a reopen link and "Start a new bouquet". Decorative only (aria-hidden); the itemized text summary remains the accessible source of truth.
- If the preview script or SVG fails to load, the live totals and order form must still work.
- Done when: the preview visually matches every selection on mobile and desktop with no horizontal overflow, no pure black, correct live totals, and all Phase 0/1 tests still pass.

## Phase 3: Ready-made bouquets and feedback
- Ready-made page: name, photo (placeholder if none), price, availability.
- Availability is changed by the admin only (controls built in Phase 5).
- Feedback form: name, message, rating 1-5. Save as "pending".
- Only approved feedback is shown publicly.
- Done when: items display and feedback is saved as pending.

## Phase 4: Gift idea requests
- Text input where a user describes a gift idea.
- Check it on the server with a keyword blocklist (sexual, violent, hateful, self-harm). Match whole words and keep the list in an editable file.
- If blocked, show: "Your idea contains inappropriate content, please modify and try again."
- If it passes, show a Three.js placeholder shape. The real 3D API comes later.
- Add a "Report" button below the result. Reports are saved for the admin.
- Log every prompt to logs/prompts.log with time and pass/block result. Tell users their text is logged.
- Limit requests per visitor to stop spam.
- [NEW] "Ask us to make this" button that turns the idea into a custom request with contact details.
- Done when: allowed and blocked examples both behave correctly.

## Phase 5: Admin and TikTok
- Admin page with a password checked on the server (from .env).
- Admin can: view orders and set status (new, making, ready, delivered), view reports and requests,
  set item availability, add review text, approve or hide reviews and feedback,
  upload a portfolio image with a caption (images only, size limit).
- Homepage shows approved reviews, the portfolio and these two videos in iframes:
  - https://www.tiktok.com/player/v1/7723929803920887079
  - https://www.tiktok.com/player/v1/7720739317500382495
- Done when: admin pages cannot be opened without logging in.

## Phase 6 (optional): 3D bouquet preview upgrade
- Upgrade the Phase 2 2D preview to a Three.js preview on the customizer page with simple stylized 3D flowers and the same Golden Angle (137.5 degrees) spiral arrangement.
- Update live when stem count, flower type or color, wrapping color or ribbon changes.
- If 3D cannot load, fall back to the 2D preview; the order form must still work.
