// Worker HTMLRewriter's global Element conflicts with HTMLSelectElement.remove.
// Narrow a DOM node by tag so this also works with detached documents and iframes.
function isSelect(node: Node | null): node is HTMLSelectElement {
    return node?.nodeName === 'SELECT';
}

export function selectElement(root: Pick<ParentNode, 'querySelector'>, selector: string): HTMLSelectElement | null {
    const node = root.querySelector(selector);
    return isSelect(node) ? node : null;
}
