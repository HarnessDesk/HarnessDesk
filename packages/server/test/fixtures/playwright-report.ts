import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/* What Playwright leaves after a run, made from the Playwright this repository has installed. */

const root = fileURLToPath(new URL('../../../../../', import.meta.url))
const playwright = createRequire(createRequire(join(root, 'package.json')).resolve('@playwright/test/package.json')).resolve('playwright/package.json')
const page = join(dirname(createRequire(playwright).resolve('playwright-core/package.json')), 'lib/vite/htmlReport')
const read = (name: string): string => readFileSync(join(page, name), 'utf8')

/** The report's page before its data, put together as its reporter does. */
export const SHELL = read('index.html')
  .replace(/<script type="module"[^>]*><\/script>/, () => `<script type="module">${read('report.js')}</script>`)
  .replace(/<link rel="stylesheet"[^>]*>/, () => `<style type='text/css'>${read('report.css')}</style>`)
/** An archive with nothing in it but its first and its last mark. */
const ZIP = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(26), Buffer.from('PK\x05\x06'), Buffer.alloc(18)]).toString('base64')
export const DATA = `<template id="playwrightReportBase64">data:application/zip;base64,${ZIP}</template>`
export const PAGE = SHELL + DATA
export const LAST_RUN = JSON.stringify({ status: 'passed', failedTests: [] }, undefined, 2)
export const hashed = (text: string, ending = '.md'): string => createHash('sha1').update(text).digest('hex') + ending

export const RESULTS = 'output/playwright/ui-system/results', REPORT = 'output/playwright/ui-system/report'
/** The two files of the real case. */
export const LEFT = { [`${RESULTS}/.last-run.json`]: LAST_RUN, [`${REPORT}/index.html`]: PAGE }
