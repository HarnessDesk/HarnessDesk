import { test } from '@playwright/test'
import { checkHoverBounds, hoverBoundsDefaults, hoverBoundsDestinations, hoverBoundsViewport } from './hover-bounds-cases'

const theme = 'light'
const scale = 1.5

test.use(hoverBoundsDefaults)

test.describe(`${theme} · ${scale * 100}%`, () => {
  test.use(hoverBoundsViewport(scale))
  for (const destination of hoverBoundsDestinations) {
    test(`${destination.id} hover bounds`, ({ page }, info) => checkHoverBounds(page, info, destination, theme))
  }
})
