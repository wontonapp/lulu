declare module 'qrcode' {
  export function toString(
    text: string,
    options?: { type?: 'svg' | 'utf8' | 'terminal'; width?: number; margin?: number; errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H' },
  ): Promise<string>
}
