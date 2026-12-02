/**
 * Provides core constants and utility functions for the application.
 * Includes environment detection (local or production), reCAPTCHA site keys,
 * language detection, and language-specific flags for localization.
 *
 * @author
 * Sébastien Kéroack <code@sebastienkeroack.com>
 * @copyright
 * 2025 Sébastien Kéroack. All rights reserved.
 * @license
 * https://github.com/SebastienKeroack/sebastienkeroack-portfolio/blob/main/LICENSE
 * Apache License
 */

/**
 * Extracts the language code from the URL path.
 * Assumes the language code is the first two characters of the path.
 *
 * @constant
 * @type {string}
 */
export const LANGUAGE = window.location.pathname.substring(1, 3);

/**
 * Determines if the current language is French.
 * Compares the extracted language code to "fr".
 *
 * @constant
 * @type {boolean}
 */
export const IS_FRENCH = LANGUAGE === 'fr';
