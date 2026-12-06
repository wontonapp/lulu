declare module 'heic-convert' {
  interface Options {
    buffer: Buffer
    format: 'JPEG' | 'PNG'
    quality?: number
  }
  export default function convert(options: Options): Promise<ArrayBuffer>
}
