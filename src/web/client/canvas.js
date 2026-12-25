// browser replacement for the node `canvas` package
exports.createCanvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height })
