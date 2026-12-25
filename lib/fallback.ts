/** Notice shown when the chart is drawn from saved bars because a TAIFEX download failed. */
export function fallbackNotice(savedThrough: string, lastBarLabel: string): string {
  return `期交所下載失敗，目前使用 ${savedThrough} 前的存檔資料。最後一根 ${lastBarLabel}。`;
}

export function isFallbackNotice(text: string): boolean {
  return text.startsWith("期交所下載失敗，目前使用 ");
}
