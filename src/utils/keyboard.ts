/** 页面级快捷键让出输入法、表单输入及打开的对话框。 */
export function shouldIgnorePageShortcut(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.repeat) return true
  const target = event.target
  if (target instanceof HTMLElement && (
    target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]')
  )) return true
  return Boolean(document.querySelector('[role="dialog"][data-state="open"], [aria-modal="true"]'))
}
