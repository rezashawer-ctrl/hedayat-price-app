# گزارش ایمنی OCR و قیمت — Hedayat Price App

**تاریخ اجرا:** ۲۰۲۶-۱۲-۱۸

**شاخهٔ کاری:** `arena/4bd14255-hedayat-price-app`

**پایهٔ گزارش:** `e51d427`؛ تغییرات تکمیلی safety/draft و این گزارش در همین branch قرار دارند

**راهنمای خواندن:** **[EXECUTED]** یعنی دستور واقعاً اجرا و نتیجهٔ آن ثبت شده است؛ **[STATIC]** یعنی فقط کد/تفاوت‌ها بررسی شده‌اند؛ **[BLOCKED]** یعنی اجرا یا اندازه‌گیری به‌دلیل داده/وابستگی/مجوز انجام نشده است. اعداد گزارش‌های قدیمی‌تر این مخزن، بدون اجرای مجدد، evidence این گزارش نیستند.

## 1) تصمیم اجرایی و دامنه

**[EXECUTED]** ادامهٔ برنامهٔ موجود انجام شد، نه بازنویسی آن. commitهای پایهٔ ایمنی ساخته شد و اصلاحات تکمیلی draft/export نیز در همین branch اضافه شد:

- `de1471e` — `Enforce fail-closed price validation and confirmed exports`
- `e51d427` — `Harden segmentation fixtures and private-safe SW stamping`

**[EXECUTED]** قانون مشترک fail-closed برای parsing، confidence، پیشنهاد، apply، فرم و export اضافه شد. قیمت ناقص به‌جای ضرب در ۱۰۰۰، برای بازبینی/ورود دستی نگه داشته می‌شود. اعمال OCR و اعمال جدول atomic هستند و JPG/PDF/share پیش از رندر، provenance و draftها را دوباره بررسی می‌کنند.

**[STATIC]** دامنهٔ بررسی شامل `extractPrice`, `proposeRows`, `readCells`, `decideCellPrice`, `applyOcr`, `applyCells` (در این checkout تابع جداگانه‌ای به نام `applyPrice` وجود نداشت)، ذخیرهٔ فرم، رندر، JPG، PDF و share بود.

**تصمیم:** این گزارش **تأیید انتشار یا release-readiness نیست**. ایمنی مسیرهای خودکار بهبود یافته، ولی دقت دست‌خط واقعی و generalization نویسنده اندازه‌گیری نشده است.

## 2) وضعیت زندهٔ Git و تفاضل کامل

**[EXECUTED]** در بررسی زنده:

- `origin/main` و `main` محلی: `1fa39b31365f84397c06b3ae05de9747abf810f1`.
- `origin/fix/ocr-incomplete-price-guard`: `daf1a2f2fe0ef7f7a64dcb07044a6d6179c339c5`.
- compare زندهٔ GitHub برای `main...fix/ocr-incomplete-price-guard`: **11 ahead / 0 behind**، merge-base `1fa39b3`؛ پنج فایل ریشه: `js/cell-cut.js`, `js/ocr.js`, `js/price-sheet.js`, `tests/ocr-price-safety.mjs`, `tests/price-sheet-decision.mjs`.
- شاخهٔ remote به نام Arena ساخته نشده و commitهای محلی این جلسه **push نشده‌اند**. بنابراین compare زندهٔ GitHub طبیعتاً commitهای محلی جدید را نشان نمی‌دهد.
- `main` ادغام یا تغییر داده نشده و Pages منتشر نشده است.

**[EXECUTED]** تفاضل کامل محلی `main...HEAD` علاوه بر پنج فایل بالا، تغییرات `js/app.js`, `js/digits.js`, فایل جدید `js/price-validation.js`, رابط `index.html` و `css/app.css`, سه Service Worker، کپی‌های `hedayat-pwa/` و `release/hedayat-pwa-publish/`، تست‌های `cells.mjs`, `e2e.mjs`, `segmentation-safety.mjs`, `sw-stamp.mjs`, `table-flow.mjs` و ابزارهای `make-synthetic.py` و `stamp-sw.mjs` را شامل می‌شود. کپی‌های public عمداً همگام شده‌اند؛ تعداد خطوط diff به‌تنهایی معیار کیفیت نیست.

**[STATIC]** یازده commit قبلی (`e2b96f0` تا `daf1a2f`) و چهار commit جدیدترِ موجود در آن شاخه بررسی شدند؛ guards قبلی به‌تنهایی کافی نبودند، چون apply/export و producerهای واقعی confirmation را پوشش نمی‌دادند.

## 3) قانون مشترک قیمت و provenance

**[EXECUTED]** فایل جدید `js/price-validation.js` نقطهٔ مشترک اعتبارسنجی است:

- `general`: مبلغ صریح ۶ تا ۹ رقم، بدون صفر ابتدایی.
- `cell`: دقیقاً سه رقم ابتدایی + `000`؛ یعنی الگوی `^[1-9][0-9]{2}000$`.
- `normalizeManualPrice`: گروه‌بندی صریح و معتبر را می‌پذیرد ولی گروه ناقص/مخلوط/حروف دلخواه را تعمیر نمی‌کند. ذخیره همیشه integer بدون جداکننده است.
- confidence فقط زمانی معتبر است که **number**، finite، در بازهٔ ۰ تا ۱۰۰ و حداقل ۶۵ باشد. رشتهٔ `'85'`, آرایهٔ `[85]`, boolean، `NaN`, `Infinity`, مقدار گم‌شده و خارج از بازه fail-closed هستند.
- در `stage='apply'` برای منبع OCR، confidence و تصویر بازبینی‌شده **دوباره** بررسی می‌شوند. ورود دستیِ صریح انسان provenance جداگانه دارد و confidence OCR را به ارث نمی‌برد.
- برای `cell`، حتی قیمت دستی نیز به مشاهدهٔ crop و تأیید جداکننده/سه صفر نیاز دارد.

**[STATIC]** این یک کنترل برنامه‌ای است، نه اثبات ریاضیِ هویت انسان یا صحت دست‌خط. evidence معتبر در UI از نمایش واقعی crop/photo و checkbox صریح می‌آید؛ یک status هندسی یا یک object دست‌ساز در تست، به‌تنهایی confirmation تولید نمی‌کند.

## 4) Parsing: ورودی/خروجی‌های اثبات‌شده

**[EXECUTED]** دستور `node tests/ocr-price-safety.mjs` با exit صفر و **133 assertions** اجرا شد. ماتریس اصلی:

| ورودی | نتیجهٔ فعلی |
|---|---|
| `298`, `۲۹۸`, `1234`, `12345` | `null`؛ هیچ ضرب در ۱۰۰۰ |
| `298,00`, `۲۹۸٬۰۰` | `null` |
| `298,0000`, `۲۹۸٬۰۰۰۰` | `null` |
| `1234567890` و عدد فارسی معادل | `null` |
| `298,000,00`, `298,000,0000`, `298,000,`, `298,000/` | `null` |
| `abc298000xyz`, `298,000abc` | `null`؛ partial match پذیرفته نمی‌شود |
| `298000 299000` | `null`؛ مبلغ مبهم انتخاب نمی‌شود |
| `298000`, `۲۹۸۰۰۰`, `۲۹۸٬۰۰۰`, `298,000`, `298 000` | `298000` |
| `1234567`, `123456789`, `1,234,567` | به‌ترتیب `1234567`, `123456789`, `1234567` |
| `۱۴۰۵/۰۹/۲۶` | `null` |
| `۷۱۵۰۰۰تومان` | `715000`؛ فقط واحد شناخته‌شدهٔ تومان/تومن مجاز است |

**[EXECUTED]** پارسر maximal numeric token را اعتبارسنجی می‌کند، نه زیررشتهٔ معتبر داخل یک token خراب. `recognitionCanvases` نیز دیگر `
D` را پاک نمی‌کند؛ بنابراین `x7-0x2` به `702` تبدیل نمی‌شود. `formatPrice` ورودی grouped/malformed را خاموش به عدد دیگری تبدیل نمی‌کند و فقط canonical digits را برای نمایش فارسی قالب‌بندی می‌کند.

## 5) Confidence و تمام مسیرهای proposal/apply

**[EXECUTED]** تست‌های `ocr-price-safety.mjs` و `price-sheet-decision.mjs` مجموعاً **200 assertions** را پاس کردند. موارد زیر با خروجی خالی/خطای بازبینی بررسی شدند:

- confidence برابر `64.99` رد و `65` و `100` (فقط number) پذیرفته می‌شود.
- `undefined`, `null`, `NaN`, `Infinity`, `'85'`, `''`, `true`, `false`, `[]`, `[85]`, `{}`, `-1` و `101` در proposal و apply رد می‌شوند.
- `proposeRows` قیمت low/invalid confidence را خالی می‌کند.
- `decideCellPrice` متن `70`, `7020`, `702000`, `702,000`, `x7-0x2` را نمی‌پذیرد؛ `702`, `۷۰۲` و `٧٠٢` در صورت سایر شرایط معتبر به `702000` می‌رسند.
- `applyOcr` بدون checkbox بازبینی، state را تغییر نمی‌دهد؛ این رفتار در Chromium واقعی نیز تست شد.
- `applyCells` برای `298` هیچ خانه‌ای را اعمال نمی‌کند؛ یک خانهٔ نامعتبر کل batch را متوقف می‌کند.
- apply منبع OCR دوباره confidence را چک می‌کند؛ apply دستیِ صریح به‌جای آن به human confirmation و اعتبار ساختار نیاز دارد.

**[STATIC]** هیچ مسیر تولیدی دیگری برای نوشتن `state.prices` از OCR پیدا نشد. `getJpeg` پیش از رندر `assertExportReady()` را صدا می‌زند و PDF/share نیز از همان `getJpeg` استفاده می‌کنند.

## 6) Segmentation، جداکننده و صفرهای انتهایی

**[EXECUTED]** دستور `node tests/segmentation-safety.mjs` با exit صفر، **59 assertions روی 14 سناریوی پیکسلی** اجرا شد. در همهٔ سناریوها مقدار بدون بازبینی انسان خالی بود. نمونهٔ خروجی واقعی تست:

| سناریو | leading / comma / tail | separatorStatus / tailZerosStatus | flags | قیمت با checkbox انسان |
|---|---:|---|---|---|
| dot کامل | 3 / true / 3 | heuristic / heuristic | [] | `702000` |
| line | 3 / true / 3 | heuristic / heuristic | `separator-shape` | خالی |
| thick | 3 / true / 3 | heuristic / heuristic | `separator-shape` | خالی |
| speck شبیه جداکننده | 3 / true / 4 | heuristic / ambiguous | `tail-count-mismatch` | خالی |
| table rules | 3 / true / 3 | heuristic / heuristic | [] | `702000` |
| zeros متصل | 3 / true / 3 | heuristic / ambiguous | `connected-tail` | خالی |
| zeros شکسته | 3 / true / 6 | heuristic / ambiguous | `tail-count-mismatch` | خالی |
| zeros نزدیک | 3 / true / 1 | heuristic / ambiguous | `tail-count-mismatch` | خالی |
| light/shadow | 3 / true / 3 | heuristic / heuristic | [] | `702000` |
| جداکننده گم‌شده | 3 / true / 2 | inferred / ambiguous | `tail-count-mismatch`, `separator-unconfirmed` | خالی |
| ۰/۱/۲/۴ صفر انتهایی | ساختار ناقص | heuristic یا inferred / ambiguous | `tail-count-mismatch` | خالی |

**[EXECUTED]** producer در `segmentCell` وضعیت `confirmed` نمی‌سازد. وضعیت‌های تولیدی `confirmed`, `inferred`, `heuristic`, `ambiguous` و `missing` به این صورت از هم جدا شده‌اند: `confirmed` فقط evidence صریح UI است؛ `inferred/heuristic` حدس هندسی‌اند؛ `ambiguous/missing` بازبینی لازم دارند. تزریق `separatorStatus='confirmed'` بدون evidence در تست رد می‌شود.

**[EXECUTED]** flagهای جدید `tail-count-mismatch`, `connected-tail`, `separator-shape` و `separator-unconfirmed` ساختار مشکوک را حتی با checkbox نیز در مسیر خودکار متوقف می‌کنند. اصلاح دستی پس از مشاهدهٔ crop ممکن است، ولی حدس الگوریتم به confirmation تبدیل نمی‌شود.

**[EXECUTED]** defect واقعی `leadingImage` اصلاح شد: قبلاً bounding box کامل کپی می‌شد؛ اکنون فقط mask component انتخاب‌شده کپی می‌شود. تست مستقیم نشان داد پیکسل جداکنندهٔ داخل bounding box سفید می‌ماند و پیکسل رقم انتخاب‌شده حفظ می‌شود. جداکننده وارد تصویر OCR ارقام نمی‌شود.

## 7) فرم، ذخیرهٔ integer و صادرات دقیق

**[EXECUTED]** در `js/app.js`:

- `priceSources` منبع/kind/confidence/confirmation/evidence هر قیمت را جدا از رشتهٔ قیمت نگه می‌دارد.
- `priceDrafts` ورود ناقص را از آخرین state تأییدشده جدا می‌کند. `298`, `298,0000`، عدد ۱۰رقمی و حتی `abc` state را جایگزین نمی‌کنند. فقط ورودی واقعاً خالی clear صریح است؛ متن نامعتبر پاک یا به رقم دیگری sanitize نمی‌شود و برای اپراتور قابل مشاهده می‌ماند.
- فرم دستی قیمت کامل ۶ تا ۹ رقم را می‌پذیرد؛ خالی‌بودن کادر مجاز است. این تغییر عمداً از رفتار قدیمیِ پذیرش هر تعداد رقم سخت‌گیرانه‌تر است.
- `applyOcr` و `applyCells` ابتدا همهٔ ردیف‌های انتخاب‌شده را validate و سپس apply می‌کنند.
- `validateExport()` هم `priceDrafts`، هم provenance هر مقدار غیرخالی و هم draftهای فعال پنل OCR/جدول را بررسی می‌کند. ردیف بدون محصول، پیشنهاد اعمال‌نشده، تغییر پس از apply و برداشتن confirmation همگی export را متوقف می‌کنند. پس از apply موفق یک snapshot ثبت می‌شود؛ ویرایش بعدی تا apply مجدد یا discard صریح بلاک می‌ماند.
- `formatPrice` جداکنندهٔ نمایشی فارسی (`۲۹۸.۰۰۰`) را فقط هنگام رندر می‌سازد؛ مقدار ذخیره‌شده `298000` و بدون جداکننده است.

**[EXECUTED]** تست مرورگر `06b` واقعاً کلیک JPG، PDF و share را در حضور draft نامعتبر انجام داد و **صفر دانلود/share** مشاهده شد؛ سپس `702000` معتبر بازیابی و export ممکن شد. تست `15b` همین سه مسیر را با OCR تأییدنشده بلاک کرد و `16b` نشان داد ویرایش یک ردیف حتی پس از apply، تا apply مجدد export را بلاک می‌کند. تست‌های عادی JPG/PDF نیز ابعاد `1024×1503`، ساختار PDF و byte-identical بودن JPEG تعبیه‌شده را پاس کردند.

## 8) رابط اپراتور و جریان واقعی ۲۴ خانه

**[EXECUTED]** `index.html` و `js/app.js` اکنون برای OCR عمومی checkbox بازبینی عکس/ردیف‌ها و برای هر خانه crop + input + checkbox مستقل «جداکننده و دقیقاً سه صفر» دارند. crop همان تصویر بریده‌شده است و اصلاح دستی کنار آن انجام می‌شود.

**[EXECUTED]** تست دائمی جدید:

```text
node tests/table-flow.mjs <pwa_dir> <playwright_pkg_dir> <synthetic-table.png>
```

روی Chromium واقعی با exit صفر اجرا شد: **24 crop و 24 checkbox** ساخته شد؛ در fixture مصنوعی اولیه **0 پیشنهاد خودکار** ثبت شد. چهار خوانش اول به‌عنوان نمونه `703/53`, `54/53`, `741/90`, `035/60` بودند و flagهای segmentation داشتند؛ این اعداد دقت واقعی نیستند. ورود `298` هم apply و هم export را بلاک کرد؛ ورود دستی کامل `777000` پیش از apply نیز export را بلاک کرد، سپس پس از تأیید اعمال شد، `validateExport().ok=true` شد و دانلود JPG واقعی انجام گرفت. هیچ خطای console ثبت نشد.

**[STATIC]** بزرگ‌نمایی/ویرایش crop و پیام‌های فارسی از نظر کد بررسی شدند؛ قضاوت بصری اپراتور روی عکس واقعی هنوز انجام نشده است.

## 9) فهرست تست‌های واقعاً اجراشده

**[EXECUTED]** محیط موقت خارج از مخزن: Node `v22.22.3`, Playwright `1.66.1`, Chromium `158.0.8127.0`, Python `3.11.2`, numpy/Pillow موقت. هیچ package manifest به مخزن اضافه نشد.

| دستور/suite | نتیجهٔ دقیق |
|---|---|
| `node tests/ocr-price-safety.mjs` | exit 0 — **133 assertions passed** |
| `node tests/price-sheet-decision.mjs` | exit 0 — **67 assertions passed** |
| `node tests/segmentation-safety.mjs` | exit 0 — **59 assertions / 14 pixel scenarios** |
| `node tests/sw-stamp.mjs` | exit 0 — exclusion، hash مستقل و idempotence موفق |
| `node tests/table-flow.mjs ...` | exit 0 — 24 crop، بلوک ناقص، apply دستی و JPG موفق |
| `node tests/e2e.mjs ... hedayat-pwa ...` | exit 0 — **29/29 passed** (log نهایی `e2e-reference-final3.log`) |
| `node tests/e2e.mjs ... release/hedayat-pwa-publish ...` | exit 0 — **29/29 passed** (log نهایی `e2e-release-final2.log`) |
| `PYTHONPATH=/tmp/hedayat-py-deps python3 tests/train_data.py` | exit 0 — **12 PASS** |
| `PYTHONPATH=/tmp/hedayat-py-deps python3 tests/train_gradcheck.py` | exit 0 — **4 PASS**; worst relative gradient error `7.66e-07` |
| `node --check` روی JS/SW/tests و stamp | exit 0 |

E2E شامل OCR آنلاین و آفلاین روی fixture لیستی **24/24**، عدم اعمال قبل از confirmation، بلاک draftهای فرم/OCR/جدول در JPG/PDF/share، ویرایش پس از apply، export، offline، عدم درخواست خارجی و update سرویس ورکر بود. این fixture مصنوعی/لیستی است و **Digit Accuracy روی دست‌خط واقعی نیست**. Emulation موبایل نیز جای Android/iPhone واقعی را نمی‌گیرد.

## 10) نتیجهٔ segmentation مصنوعی و محدودیت آن

**[EXECUTED]** بعد از اصلاح portability فونت، `python tools/make-synthetic.py` شش تصویر ساخت و `node tests/cells.mjs` واقعاً اجرا شد: **2/6 cases passed** و exit 1.

- PASS: `dark-blur`, `strong`.
- FAIL: `clean` (`#23 leading=2`), `persp-shadow` (`#5 leading=2`), `rotate-12` (`#11 leading=1`), `rotate8` (`#1 leading=4`).
- در هر شش مورد `cells=24` و `truthHit=24/24` بود؛ بنابراین تشخیص موقعیت ۲۴ خانه با صحت ساختار ارقام یکسان نیست.
- اجرای بدون ورودی اکنون exit **2** و `0/0 cases passed` می‌دهد؛ دیگر false-green نیست.

**[STATIC]** برای پاس‌کردن مصنوعی‌ها، مدل یا آستانه روی test set تنظیم نشد و داده تکرار/تقویت مصنوعی برای inflating accuracy استفاده نشد. شکست‌های بالا باقی‌مانده و باید با دادهٔ برچسب‌دار مستقل تشخیص داده شوند.

## 11) Label، parity، training و evaluation

**[EXECUTED]** `node tests/label.mjs` بعد از **20 PASS** در تست real photo به `ENOENT` برای `samples/real1.pgm` و سپس `samples/real1.jpg` رسید و exit 1 داشت. بنابراین claim قدیمی «36/36» برای این اجرا معتبر نیست.

**[EXECUTED]** `node tests/digit-parity.mjs` با `ERR_MODULE_NOT_FOUND` برای `js/digit-model.js` و exit 1 متوقف شد. هیچ parity عددی گزارش نمی‌شود.

**[EXECUTED]** `tools/train/train.py` با data directory خالی و `--epochs 1` اجرا شد و با پیام `No training data: no verified real samples and no synthetic samples were found.` و exit 1 متوقف شد. مدل واقعی train/evaluate نشد. تست‌های pure داده و گرادیان موفق بودند، ولی accuracy trivial شبکه (`1.000`) Accuracy دست‌خط نیست.

**[STATIC]** لودر آموزش فقط قطعات `verified` و بدون flag را می‌پذیرد و split را بر اساس writer انجام می‌دهد؛ این review کد است، نه وجود دادهٔ واقعی. مدل CNN فعال در برنامه وجود ندارد و به SW وصل نیست.

## 12) دو تصویر واقعی و متریک‌های ۴۵ قیمت

**[BLOCKED]** فایل‌های زیر در workspace وجود ندارند و جست‌وجوی فعلی Google Drive برای هر دو نام دقیق و برای `IMG_20261217`/`real1`/`real2` صفر نتیجه داد:

- `IMG_20261217_082047_942.jpg`
- `IMG_20261217_134525_570.jpg`

همچنین ground truth تأییدشدهٔ ۴۵ قیمت و برچسب رقم/خانه در دسترس نیست. در نتیجه **صفر از ۴۵ قیمت ارزیابی شده** و هیچ درصد ساخته نشده است:

| متریک (باید جدا گزارش شود) | وضعیت فعلی |
|---|---|
| Digit Accuracy | **N/A** — تعریف پس از دریافت لیبل: ارقام درست / کل ارقام قابل ارزیابی |
| Exact Price Accuracy | **N/A** — قیمت کامل دقیقاً برابر integer مرجع / ۴۵ |
| Wrong Auto-Proposal Rate | **N/A** — پیشنهاد خودکار غیرخالیِ اشتباه / ۴۵ (و شمارندهٔ خام نیز گزارش شود) |
| Manual Review Rate | **N/A** — خانه‌های نیازمند بازبینی / ۴۵ |
| Confidence Calibration | **N/A** — مقایسهٔ binهای confidence با correctness واقعی؛ confidence تسرکت لزوماً probability کالیبره نیست |

**[BLOCKED]** دو تصویر حتی پس از دریافت، متعلق به **یک نویسنده** هستند؛ بنابراین independent-writer generalization از آنها نتیجه نمی‌شود. توزیع ۲۴ خانه و خانه‌های خالی نیز بدون تصویر/لیبل فرض نمی‌شود. برای اجرای cell-by-cell، صاحب داده باید دو JPG و فایل CSV/JSON شامل `image`, `cell`, `expected_integer`, برچسب ارقام و خانه‌های خالی/خط‌تیره را فراهم کند.

## 13) پیش‌پردازش، پرسپکتیو، ارقام فارسی و generalization

**[STATIC]** `prepareImage` جهت EXIF، grayscale، percentile contrast stretch و آستانهٔ Otsu را بررسی شد؛ `decodeToCanvas` و `rectifyTable` برای کاهش اندازه و اصلاح پرسپکتیو بررسی شدند. `cutCells` تقسیم ۳ بخش × ۸ ردیف را انجام می‌دهد. این review کد، جای آزمون عکس واقعی را نمی‌گیرد.

**[EXECUTED]** شش حالت synthetic rotation/perspective/shadow/dark/blur اجرا شدند؛ نتیجهٔ ساختار آنها در بخش ۱۰ آمده است. نرمال‌سازی Persian/Arabic-Indic/ASCII و نمایش فارسی در تست‌های pure و Chromium اجرا شد.

**[STATIC]** دادهٔ synthetic فقط برای سلامت خط لوله است. هیچ test-set model selection، duplicate-based inflation یا ادعای writer generalization انجام نشده است. برای ادعای واقعی به نویسندگان مستقل و lockشدهٔ test نیاز است؛ دو تصویر یک نویسنده کافی نیست.

## 14) Service Worker، درخت مرجع و حریم خصوصی

**[EXECUTED]** مرجع مستند در `README.md`: `hedayat-pwa/` سورس کامل، ریشه مسیر GitHub Pages و `release/hedayat-pwa-publish/` کپی انتشار است. هر سه درخت public همگام شدند. Service Worker هر سه byte-identical است:

- `VERSION = b24636d36566`
- ۳۶ فایل در `PRECACHE` به‌علاوهٔ `./` (۳۷ entry در آزمون مرورگر)
- SHA-256 فایل SW در هر سه درخت: `3f73379d9687441b56d8c359257ef6f57168109421cf94273f024cce9b5d6f1b`
- `js/price-validation.js` در precache وجود دارد.

**[EXECUTED]** `tools/stamp-sw.mjs` اکنون هنگام اجرا روی ریشه نیز `tests`, `tools`, `docs`, `samples`, `training-data`, `training_data`, `backup_original`, کپی‌های تو در تو، `js/digit-model.js` و الگوهای تصویر خصوصی/NPZ/PGM را وارد precache نمی‌کند. `tests/sw-stamp.mjs` با فایل‌های جعلی خصوصی این exclusion و hash مستقل را پاس کرد.

**[STATIC]** API صفحات GitHub وضعیت `built` و source را `main` با path `/` نشان می‌دهد. این جلسه push/merge/Pages release انجام نداده است. exclusion از precache به‌معنای حذف فایل از Git یا Pages نیست: ریشه هنوز فایل‌های توسعه و `backup_original/Hedayat-Local-Price-Updater.original.html` و دو fixture tracked دارد. انتشار ریشه بدون review حریم خصوصی مجاز نیست؛ `release/hedayat-pwa-publish/` درخت پاک public است. هیچ فایل خصوصی حذف یا overwrite نشده است.

## 15) کارهای باقی‌مانده و مجوز لازم

**[BLOCKED]** پیش از هر انتشار باید:

1. دو JPG نام‌برده و ground truth تأییدشدهٔ ۴۵ قیمت دریافت و ارزیابی cell-by-cell اجرا شود؛ پنج متریک بخش ۱۲ جدا و با شمارندهٔ خام گزارش شوند.
2. شکست‌های `cells.mjs` (۲/۶) روی دادهٔ مستقل بررسی و بدون tuning روی test set برطرف شوند.
3. `samples/real1.pgm/.jpg` و مدل/وابستگی‌های parity برای اجرای کامل label و parity فراهم شوند؛ نتایج فعلی را pass اعلام نکنیم.
4. آموزش/ارزیابی با دادهٔ واقعی verified و نویسندگان مستقل انجام شود؛ synthetic-only metric به دست‌خط تعمیم داده نشود.
5. regression وreal-browser روی دستگاه‌های Android/iPhone واقعی، JPG/PDF، offline و update مجدد اجرا شود.
6. محتوای ریشه/Pages از نظر فایل‌های توسعه و شخصی review و یک artifact انتشارِ فقط-public ساخته شود.

**[EXECUTED]** تا اینجا فقط branch کاری محلی تغییر کرده است. **هیچ push، merge به `main` یا انتشار Pages انجام نشده است.** پس از review این گزارش، انتشار فقط با authorization صریح صاحب مخزن و سپس اجرای checklist بالا مجاز است.
