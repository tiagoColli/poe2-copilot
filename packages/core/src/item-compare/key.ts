// Example: `+#% to Cold Resistance` and `-#% to Cold Resistance` share a key;
// the dash of a `#-#` range follows a `#` and stays.
const SIGN_BEFORE_NUMBER = /(?<![\w#)])[+-]#/g

export function modKey(template: string): string {
  return template.replace(SIGN_BEFORE_NUMBER, '#')
}
