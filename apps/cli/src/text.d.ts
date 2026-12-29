// Files that are part of the program as text (`with { type: "text" }`).
declare module "*.md" {
  const text: string
  export default text
}

// Pictures that are part of the program (`with { type: "file" }`): a path to read with Bun.file, in the binary too.
declare module "*.png" {
  const path: string
  export default path
}
