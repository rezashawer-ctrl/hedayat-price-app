# Hedayat Price Updater (PWA آفلاین)

به‌روزرسانی پوستر لیست قیمت «زیبا مرغ هدایت دزفول»: فقط قیمت‌ها و تاریخ جایگزین می‌شوند، طراحی پوستر اصلی دست‌نخورده می‌ماند.

## ساختار
| مسیر | توضیح |
|------|-------|
| `hedayat-pwa/` | **سورس کامل برنامه** (HTML/CSS/JS استاتیک، بدون build) |
| ریشه (`main/root`) | مسیر انتشار GitHub Pages؛ فایل‌های برنامه در ریشه باید با `hedayat-pwa/` یکسان باشند |
| `release/hedayat-pwa-publish/` | نسخهٔ نهایی آمادهٔ انتشار روی HTTPS (کپی عین `hedayat-pwa/`) |
| `backup_original/` | فایل HTML اولیه، بدون تغییر. SHA‑256: `f55170b8d54eaca209649d405bf97560bec152b55e3ed08de2e667275e0bfe48`؛ نسخه‌های پشتیبان قبلی برنامه هم اینجا هستند (در Git نیستند) |
| `docs/` | راهنمای iPhone، Android، اجرای محلی، گزارش تست، محدودیت‌ها، برنامهٔ OCR |
| `tools/` | اندازه‌گیری کادرها، ساخت آیکن، مهر نسخهٔ Service Worker، وب‌سرور محلی، ابزار برچسب‌گذاری، آموزش مدل ارقام |
| `tests/` | تست خودکار Playwright، تست برش جدول، تست ابزار برچسب‌گذاری، تست‌های مدل ارقام |
| `samples/`، `training-data/` و `tests/fixtures/` | دادهٔ خصوصی و آموزشی؛ در `.gitignore` هستند و نباید در مخزن عمومی قرار بگیرند |

## معماری
- **یک منبع رندر:** `js/renderer.js` پوستر اصلی را روی Canvas هم‌اندازه (۱۰۲۴×۱۵۰۳) می‌کشد، قیمت قدیمی هر کادر را با بافت کادر طلایی خالی خود پوستر می‌پوشاند و قیمت جدید را وسط می‌نویسد. پیش‌نمایش، JPG، PDF و اشتراک‌گذاری همه از همین Canvas می‌آیند؛ PDF همان بایت‌های JPG را در خود دارد.
- **مختصات:** `js/layout.js` (۲۴ کادر قیمت + کادر تاریخ، اندازه‌گیری‌شده روی پیکسل‌ها).
- **OCR:** `js/ocr.js` + `vendor/tesseract/` (Tesseract.js، مدل فارسی محلی).
- **جدول ۲۴ خانه:** `js/table-detect.js` (تشخیص و صاف‌کردن جدول)، `js/cell-cut.js` (برش ۲۴ خانه و جداسازی ارقام)، `js/price-sheet.js` (اتصال مرورگر). نتیجه فقط پیشنهاد است و با تأیید کاربر اعمال می‌شود.
- **تاریخ شمسی:** `js/jalali.js` + `vendor/jalaali.js`.
- **PWA:** `manifest.webmanifest`, `service-worker.js` (پیش‌ذخیره + نسخه‌بندی با هش محتوا), `offline.html`, `icons/`.
- **مدل ارقام دست‌نویس (آزمایشی):** `js/digit-model.js` + `tools/train/`؛ به برنامه وصل نیست و در Cache نیست. جزئیات: `docs/OCR-PLAN.md`.
- بدون دیتابیس، حساب کاربری، API یا CDN؛ هیچ عکسی ارسال یا ذخیره نمی‌شود.

شروع سریع: [docs/RUN-LOCAL.md](docs/RUN-LOCAL.md) · محدودیت‌ها: [docs/LIMITATIONS.md](docs/LIMITATIONS.md) · تست‌ها: [docs/TEST-REPORT.md](docs/TEST-REPORT.md) · برنامهٔ OCR: [docs/OCR-PLAN.md](docs/OCR-PLAN.md)
