import { chromium } from 'playwright'
const b = await chromium.launchPersistentContext((process.env.R71_PROFILES ?? '/srv/wonton/tmp/r71/profiles') + '/' + process.argv[2], { headless: true })
console.log(JSON.stringify(await b.cookies()))
await b.close()
