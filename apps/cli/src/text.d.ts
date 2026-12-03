// Files that are part of the program as text (`with { type: "text" }`).
declare module "*.md" {
  const text: string
  export default text
}
