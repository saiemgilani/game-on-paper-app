// Bootstrap discovers the associated detail row through href. Keep the two
// attributes together for drive and play rows, including disabled rows.
export function rowCollapse(enabled: boolean, href: string) {
    return { 'data-bs-toggle': enabled ? 'collapse' : '', href };
}
