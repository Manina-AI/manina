/** Files the program carries inside itself (Bun's `with { type: "file" }`): the import is the file's path. */
declare module "*.wasm" {
  const path: string
  export default path
}
