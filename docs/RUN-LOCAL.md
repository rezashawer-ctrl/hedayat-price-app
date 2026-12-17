# اجرای محلی برای تست

برنامه هیچ مرحلهٔ build یا وابستگی npm ندارد. فقط یک وب‌سرور استاتیک لازم است.
(`localhost` برای مرورگر «محیط امن» حساب می‌شود، پس Service Worker و نصب PWA روی آن هم کار می‌کند.)

## با Node.js (سرور آمادهٔ همین پروژه)
```powershell
node tools/serve.mjs hedayat-pwa 8080
```
سپس در Chrome بروید به `http://localhost:8080/` — مسیر دقیق پوشه را اگر نسبی نبود کامل بدهید:
```powershell
node tools/serve.mjs "C:\مسیر\پروژه\hedayat-pwa" 8080
```

## با Python
```powershell
python -m http.server 8080 --directory hedayat-pwa
```

## تست از روی گوشی در همان Wi‑Fi
روی HTTP غیر‌localhost، مرورگر گوشی Service Worker را فعال نمی‌کند (نصب/آفلاین کار نمی‌کند)؛ برای تست واقعی گوشی از یک میزبان HTTPS استفاده کنید (مثلاً Cloudflare Pages، Netlify، GitHub Pages) یا در Chrome دسکتاپ با `chrome://inspect` پورت‌فوروارد کنید.

## تست‌های خودکار
Playwright فقط برای تست لازم است (جزو برنامه نیست):
```powershell
npm i playwright            # یک پوشهٔ موقت
node tests/e2e.mjs hedayat-pwa <مسیر پوشهٔ node_modules/playwright>
```
(به Google Chrome نصب‌شده نیاز دارد.) گزارش در `tests/report.json` نوشته می‌شود.

## بعد از هر تغییر در فایل‌های برنامه
```powershell
node tools/stamp-sw.mjs hedayat-pwa
```
این دستور فهرست Cache و شمارهٔ نسخه (هش محتوا) را در `service-worker.js` به‌روز می‌کند تا کاربران نسخهٔ جدید را دریافت کنند.

## انتشار روی HTTPS
محتوای پوشهٔ `release/hedayat-pwa-publish` را همان‌طور که هست روی هر میزبان استاتیک HTTPS بگذارید (ریشهٔ دامنه یا زیرپوشه هر دو کار می‌کنند؛ همهٔ مسیرها نسبی‌اند). نیازی به تنظیم سرور نیست؛ فقط `manifest.webmanifest` بهتر است با نوع `application/manifest+json` سرو شود (اکثر میزبان‌ها خودکار این کار را می‌کنند).
