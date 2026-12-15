# Social Media Flyers

One folder per promotion, named `YYYY-MM-DD_promotion-name`. The date is the day the promotion starts running. Sorting the folders by name gives you the posting calendar.

## Campaign calendar

| Start date | Folder | Offering | Run window |
| --- | --- | --- | --- |
| 2026-12-15 | `2026-12-15_year-end-payment-links` | Payment links (WhatsApp / SMS / email, M-Pesa & card) | 15 Dec 2026 – 4 Jan 2027 |
| 2027-01-05 | `2027-01-05_new-year-workspace` | All-in-one workspace, 30-day trial | 5 Jan – 18 Jan 2027 |
| 2027-01-19 | `2027-01-19_gantt-project-planning` | Projects & Gantt charts | 19 Jan – 1 Feb 2027 |
| 2027-02-02 | `2027-02-02_quotation-to-invoice` | Quotations, one-click conversion to invoice | 2 Feb – 15 Feb 2027 |
| 2027-02-16 | `2027-02-16_pay-per-document` | Single invoice / quotation, no subscription | 16 Feb – 1 Mar 2027 |
| 2027-03-02 | `2027-03-02_multi-currency-invoicing` | 160 currencies | 2 Mar – 15 Mar 2027 |
| 2027-03-16 | `2027-03-16_invoice-templates-branding` | 8 templates & brand colours | 16 Mar – 5 Apr 2027 |
| 2027-04-06 | `2027-04-06_recurring-maintenance` | Retainers, SLAs, recurring invoices | 6 Apr – 19 Apr 2027 |
| 2027-04-20 | `2027-04-20_expenses-and-vat` | Expenses, input VAT, project P&L | 20 Apr – 3 May 2027 |
| 2027-05-04 | `2027-05-04_team-collaboration` | Team roles & access control | 4 May – 17 May 2027 |
| 2027-05-18 | `2027-05-18_calendar-sync` | Google / Apple / Outlook calendar sync | 18 May – 31 May 2027 |

## Copy deck (PDF)

`social-media-copy_2026-12-15_to_2027-05-31.pdf` has the text to post alongside the flyers. Each promotion gets two pages with:

- opening hooks (also usable as ad headlines)
- a Facebook post
- an Instagram caption
- a LinkedIn post
- two X posts
- a WhatsApp Status/broadcast message
- four story text frames

The last page has the profile bio, call-to-action lines, brand hashtags and ready replies to common comments and DMs. The text lives in `_generator/copy.js`. Rebuild the PDF with `node marketing/materials/_generator/build-copy-pdf.js`, after `build.js`, because it shows flyer thumbnails.

## What's in each folder

| File | Size | Use it on |
| --- | --- | --- |
| `square-1080x1080.png` | 1:1 | Instagram feed, Facebook feed |
| `portrait-1080x1350.png` | 4:5 | Instagram / Facebook / LinkedIn feed (more screen space) |
| `story-1080x1920.png` | 9:16 | Instagram & Facebook Stories, WhatsApp Status, TikTok, Reels cover |
| `landscape-1200x628.png` | 1.91:1 | LinkedIn, X (Twitter), Facebook link posts |
| `caption.md` | – | Captions for Instagram/Facebook, LinkedIn, X and WhatsApp |

The square and landscape versions leave out the bullet points, because they have less space. Story versions keep the top 200 px and bottom 230 px clear of text, so app overlays don't cover it.

## Notes

- **No prices on the artwork.** Plan and pay-per-document prices are set in the admin panel and can change. If you want a price promotion, add it to the campaign's `sub` or `points` text and rebuild.
- All feature claims match the public landing pages (`src/views/pages/marketing/`). If a feature changes, update `_generator/campaigns.js` and rebuild.
- Client names, invoice numbers and amounts in the mock-ups are fictional sample data.

## Adding or changing a promotion

The flyers are generated from code. Don't edit the PNGs by hand.

1. Edit or add an entry in `_generator/campaigns.js`. Set `date` (the start date, which becomes the folder name), `slug`, `theme` (`dark` / `light`), the copy, and a `visual` (reuse one of the existing mock-ups or add a new one).
2. Rebuild everything, or rebuild a single promotion:

   ```bash
   node marketing/materials/_generator/build.js
   node marketing/materials/_generator/build.js calendar-sync
   ```

Requirements: Google Chrome at `/usr/bin/google-chrome` (or set `CHROME_PATH`) and the project's `puppeteer-core` dependency. The IBM Plex fonts (SIL Open Font License) are bundled in `_generator/fonts/`, so builds work offline.

To reuse a seasonal promotion next year, copy its entry, change the `date` and any year-specific text (e.g. "Close 2026…"), and rebuild. You get a new dated folder and the old one stays as an archive.
