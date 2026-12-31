import { describe, expect, it } from 'vitest'
import { PRIMARY_ROUTES, visibleRoutes } from '@renderer/components/shell/routes'
import { settingsFixture } from '@test/mocks/backend/fixtures'

describe('shell routes feature guards', () => {
  it('shows /shoot in the rail only while shootEnabled is on', () => {
    const shootRoute = PRIMARY_ROUTES.find((route) => route.to === '/shoot')
    expect(shootRoute).toBeDefined()
    expect(shootRoute?.feature).toBe('shootEnabled')
    expect(shootRoute?.label).toBe('出片')

    expect(visibleRoutes(settingsFixture()).some((route) => route.to === '/shoot')).toBe(false)
    expect(visibleRoutes(settingsFixture({ shootEnabled: false })).map((route) => route.to)).not.toContain('/shoot')
    expect(visibleRoutes(settingsFixture({ shootEnabled: true })).map((route) => route.to)).toContain('/shoot')
  })
})
