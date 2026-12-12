export function reserveScrollSpace(element: { style: { paddingBottom: string; scrollPaddingBottom: string } }, height: number): void {
    const reservation = Number.isFinite(height) && height > 0 ? `${height + 24}px` : '120px';
    element.style.paddingBottom = reservation;
    element.style.scrollPaddingBottom = reservation;
}
