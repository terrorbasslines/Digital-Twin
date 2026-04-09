const sharp = require('sharp');
const fs = require('fs');
const path = require('path');

const MODEL_DIR = path.join(__dirname, '..', 'public', 'models', 'peter');

async function main() {
  // 1. Strip alpha from all PNG textures
  const files = fs.readdirSync(MODEL_DIR).filter(f => f.endsWith('.png'));

  for (const file of files) {
    const filePath = path.join(MODEL_DIR, file);
    const outPath = filePath; // overwrite in place

    console.log(`Stripping alpha: ${file}`);
    const buffer = await sharp(filePath)
      .flatten({ background: { r: 128, g: 128, b: 128 } }) // fill transparent areas with gray (skin-like)
      .removeAlpha()
      .png()
      .toBuffer();

    fs.writeFileSync(outPath, buffer);
  }

  // 2. Fix GLTF — remove alphaMode and doubleSided from materials
  const gltfPath = path.join(MODEL_DIR, 'Peter.gltf');
  const gltf = JSON.parse(fs.readFileSync(gltfPath, 'utf8'));

  if (gltf.materials) {
    for (const mat of gltf.materials) {
      delete mat.alphaMode;
      delete mat.doubleSided;
      console.log(`Fixed material: ${mat.name}`);
    }
  }

  fs.writeFileSync(gltfPath, JSON.stringify(gltf, null, 2));
  console.log('\nDone! All textures stripped of alpha, GLTF materials fixed.');
}

main().catch(console.error);
