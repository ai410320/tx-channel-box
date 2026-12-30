/** Notice shown when the chart is drawn from saved bars because a TAIFEX download failed. */
export function fallbackNotice(savedThrough: string, lastBarLabel: string): string {
  return `期交所歷史行情下載失敗，歷史 K 棒先用 ${savedThrough} 前的存檔。最後一根 ${lastBarLabel}。`;
}

export function isFallbackNotice(text: string): boolean {
  return text.startsWith("期交所歷史行情下載失敗，")
    || text.startsWith("期交所下載失敗，目前使用 ")
    || text.startsWith("存檔最後一根是 ");
}
