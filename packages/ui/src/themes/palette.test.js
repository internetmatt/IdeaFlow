import { alpha, darken, decomposeColor } from '@mui/material/styles'
import themePalette from './palette'

const paletteFor = (isDarkMode) => themePalette({ customization: { isDarkMode, navType: isDarkMode ? 'dark' : 'light' }, colors: {} })

const tokenColors = (palette) => ({
    'primary.light': palette.primary.light,
    'primary.main': palette.primary.main,
    'primary.dark': palette.primary.dark,
    'secondary.main': palette.secondary.main,
    'error.main': palette.error.main,
    'warning.main': palette.warning.main,
    'success.main': palette.success.main,
    'text.primary': palette.text.primary,
    'text.secondary': palette.text.secondary,
    divider: palette.divider,
    'background.paper': palette.background.paper,
    'background.default': palette.background.default
})

describe('themePalette', () => {
    it.each([false, true])('gives MUI real colours it can manipulate (dark mode: %s)', (isDarkMode) => {
        for (const [name, value] of Object.entries(tokenColors(paletteFor(isDarkMode)))) {
            expect({ name, value }).toEqual({ name, value: expect.stringMatching(/^#[0-9A-Fa-f]{6}$/) })
            expect(() => decomposeColor(value)).not.toThrow()
            expect(() => alpha(value, 0.5)).not.toThrow()
            expect(() => darken(value, 0.2)).not.toThrow()
        }
    })

    it('switches token values with dark mode', () => {
        expect(paletteFor(false).background.paper).not.toBe(paletteFor(true).background.paper)
    })
})
