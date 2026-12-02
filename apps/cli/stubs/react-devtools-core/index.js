// Ink connects to React's devtools when DEV=true. The bundler puts that import into the program whether it is
// used or not, so there has to be something to import: this, which does nothing.
export default { initialize() {}, connectToDevTools() {} }
