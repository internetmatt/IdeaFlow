/**
 * Color intention that you want to used in your theme.
 * Primary, status, text, and background read @internetmatt/design-tokens
 * (packages/ui/src/themes/internetmatt-tokens.css). MUI stays.
 * @param {JsonObject} theme Theme customization object
 */

/**
 * Hex values of the @internetmatt/design-tokens variables this palette uses,
 * copied from internetmatt-tokens.css (light = `:root, [data-theme="light"]`,
 * dark = `[data-theme="dark"]`, the rest from `:root`).
 *
 * MUI's palette must hold real colours: it runs alpha(), darken() and
 * getContrastText() on them, and a CSS `var(...)` string throws MUI error #9
 * at render. Keep these in step with the CSS file when the tokens change.
 */
const LIGHT_TOKENS = {
    'colors-danger-background': '#FED9CC',
    'colors-danger-dark': '#A4373A',
    'colors-danger-default': '#E81123',
    'colors-info-light': '#E3F2FD',
    'colors-primary-active': '#005A9E',
    'colors-success-dark': '#004B1C',
    'colors-success-default': '#107C10',
    'colors-success-light': '#7FBA00',
    'colors-warning-background': '#FFF4CE',
    'colors-warning-dark': '#D83B01',
    'colors-warning-default': '#FFB900',
    'theme-colors-background': '#FFFFFF',
    'theme-colors-background-secondary': '#F5F5F5',
    'theme-colors-border': '#E1E1E1',
    'theme-colors-primary': '#0078D4',
    'theme-colors-secondary': '#50E6FF',
    'theme-colors-text': '#333333',
    'theme-colors-text-disabled': '#A6A6A6',
    'theme-colors-text-secondary': '#666666'
}

const DARK_TOKENS = {
    'colors-danger-background': '#FED9CC',
    'colors-danger-dark': '#A4373A',
    'colors-danger-default': '#E81123',
    'colors-info-light': '#E3F2FD',
    'colors-primary-active': '#005A9E',
    'colors-success-dark': '#004B1C',
    'colors-success-default': '#107C10',
    'colors-success-light': '#7FBA00',
    'colors-warning-background': '#FFF4CE',
    'colors-warning-dark': '#D83B01',
    'colors-warning-default': '#FFB900',
    'theme-colors-background': '#1F1F1F',
    'theme-colors-background-secondary': '#2D2D2D',
    'theme-colors-border': '#3C3C3C',
    'theme-colors-primary': '#50E6FF',
    'theme-colors-secondary': '#0078D4',
    'theme-colors-text': '#FFFFFF',
    'theme-colors-text-disabled': '#666666',
    'theme-colors-text-secondary': '#B3B3B3'
}

export default function themePalette(theme) {
    const tokens = theme?.customization?.isDarkMode ? DARK_TOKENS : LIGHT_TOKENS
    return {
        mode: theme?.customization?.navType,
        transparent: theme.colors?.transparent,
        common: {
            black: theme.colors?.darkPaper,
            dark: theme.colors?.darkPrimaryMain
        },
        primary: {
            light: tokens['colors-info-light'],
            main: tokens['theme-colors-primary'],
            dark: tokens['colors-primary-active'],
            200: theme.customization.isDarkMode ? theme.colors?.darkPrimary200 : theme.colors?.primary200,
            800: theme.customization.isDarkMode ? theme.colors?.darkPrimary800 : theme.colors?.primary800
        },
        secondary: {
            light: theme.customization.isDarkMode ? theme.colors?.darkSecondaryLight : theme.colors?.secondaryLight,
            main: tokens['theme-colors-secondary'],
            dark: theme.customization.isDarkMode ? theme.colors?.darkSecondaryDark : theme.colors?.secondaryDark,
            200: theme.colors?.secondary200,
            800: theme.colors?.secondary800
        },
        error: {
            light: tokens['colors-danger-background'],
            main: tokens['colors-danger-default'],
            dark: tokens['colors-danger-dark']
        },
        orange: {
            light: theme.colors?.orangeLight,
            main: theme.colors?.orangeMain,
            dark: theme.colors?.orangeDark
        },
        teal: {
            light: theme.colors?.tealLight,
            main: theme.colors?.tealMain,
            dark: theme.colors?.tealDark
        },
        warning: {
            light: tokens['colors-warning-background'],
            main: tokens['colors-warning-default'],
            dark: tokens['colors-warning-dark']
        },
        success: {
            light: tokens['colors-success-light'],
            200: tokens['colors-success-light'],
            main: tokens['colors-success-default'],
            dark: tokens['colors-success-dark']
        },
        grey: {
            50: theme.colors?.grey50,
            100: theme.colors?.grey100,
            200: theme.colors?.grey200,
            300: theme.colors?.grey300,
            500: theme.darkTextSecondary,
            600: theme.heading,
            700: theme.darkTextPrimary,
            900: theme.textDark
        },
        dark: {
            light: theme.colors?.darkTextPrimary,
            main: theme.colors?.darkLevel1,
            dark: theme.colors?.darkLevel2,
            800: theme.colors?.darkBackground,
            900: theme.colors?.darkPaper
        },
        text: {
            primary: tokens['theme-colors-text'],
            secondary: tokens['theme-colors-text-secondary'],
            dark: tokens['theme-colors-text'],
            hint: tokens['theme-colors-text-disabled']
        },
        divider: tokens['theme-colors-border'],
        background: {
            paper: tokens['theme-colors-background'],
            default: tokens['theme-colors-background-secondary']
        },
        textBackground: {
            main: theme.customization.isDarkMode ? theme.colors?.darkPrimary800 : theme.colors?.grey50,
            border: theme.customization.isDarkMode ? theme.colors?.transparent : theme.colors?.grey400
        },
        card: {
            main: theme.customization.isDarkMode ? theme.colors?.darkPrimaryMain : theme.colors?.paper,
            light: theme.customization.isDarkMode ? theme.colors?.darkPrimary200 : theme.colors?.paper,
            hover: theme.customization.isDarkMode ? theme.colors?.darkPrimary800 : theme.colors?.paper
        },
        asyncSelect: {
            main: theme.customization.isDarkMode ? theme.colors?.darkPrimary800 : theme.colors?.grey50
        },
        timeMessage: {
            main: theme.customization.isDarkMode ? theme.colors?.darkLevel2 : theme.colors?.grey200
        },
        canvasHeader: {
            deployLight: theme.colors?.primaryLight,
            deployDark: theme.colors?.primaryDark,
            saveLight: theme.colors?.secondaryLight,
            saveDark: theme.colors?.secondaryDark,
            settingsLight: theme.colors?.grey300,
            settingsDark: theme.colors?.grey700
        },
        codeEditor: {
            main: theme.customization.isDarkMode ? theme.colors?.darkPrimary800 : theme.colors?.primaryLight
        },
        nodeToolTip: {
            background: theme.customization.isDarkMode ? theme.colors?.darkPrimary800 : theme.colors?.paper,
            color: theme.customization.isDarkMode ? theme.colors?.paper : 'rgba(0, 0, 0, 0.87)'
        }
    }
}
