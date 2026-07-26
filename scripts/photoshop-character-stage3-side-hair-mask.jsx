#target photoshop
app.displayDialogs = DialogModes.NO;

var inputFile = new File('E:/ComfyUI/input/desktop_agent_photoshop_runner/character_stage3_side_hair_mask_input.png');
var outputDir = new Folder('E:/ComfyUI/output/DesktopAgent/Photoshop');
if (!outputDir.exists) outputDir.create();
if (!inputFile.exists) throw new Error('Allowlisted side-hair mask staging input is missing.');

var sourceDocument = app.open(inputFile);
if (sourceDocument.width.as('px') !== 768 || sourceDocument.height.as('px') !== 1280) {
  sourceDocument.close(SaveOptions.DONOTSAVECHANGES);
  throw new Error('Side-hair mask source must be exactly 768x1280 pixels.');
}
sourceDocument.close(SaveOptions.DONOTSAVECHANGES);

var documentRef = app.documents.add(
  768,
  1280,
  72,
  'Character stage 3 side hair repair mask',
  NewDocumentMode.RGB,
  DocumentFill.WHITE
);
documentRef.activeLayer.name = 'Protected area - black';
var black = new SolidColor();
black.rgb.red = 0;
black.rgb.green = 0;
black.rgb.blue = 0;
documentRef.selection.selectAll();
documentRef.selection.fill(black, ColorBlendMode.NORMAL, 100, false);
documentRef.selection.deselect();

var hairMaskLayer = documentRef.artLayers.add();
hairMaskLayer.name = 'Editable side hair only - white';
documentRef.activeLayer = hairMaskLayer;

// The two polygons cover the crown/back mass and side-swept fringe in the
// approved 768x1280 side asset.  They stop above the eye, ear, jaw and collar,
// so identity, headset, skin and wardrobe remain outside the editable mask.
var crown = [
  [246, 84], [270, 68], [316, 61], [366, 65], [410, 79], [432, 102],
  [432, 139], [421, 171], [404, 196], [383, 218], [359, 216], [350, 197],
  [359, 175], [372, 151], [378, 124], [362, 105], [326, 98], [291, 108],
  [269, 128], [258, 156], [246, 154]
];
var fringe = [
  [255, 119], [278, 105], [310, 99], [344, 105], [349, 122], [338, 143],
  [321, 165], [303, 181], [282, 176], [267, 158], [255, 147]
];

documentRef.selection.select(crown, SelectionType.REPLACE, 0, false);
documentRef.selection.select(fringe, SelectionType.EXTEND, 0, false);
documentRef.selection.feather(5);
var white = new SolidColor();
white.rgb.red = 255;
white.rgb.green = 255;
white.rgb.blue = 255;
documentRef.selection.fill(white, ColorBlendMode.NORMAL, 100, false);
documentRef.selection.deselect();

var psdOptions = new PhotoshopSaveOptions();
psdOptions.layers = true;
documentRef.saveAs(
  new File(outputDir.fsName + '/character_stage3_side_hair_mask.psd'),
  psdOptions,
  true,
  Extension.LOWERCASE
);
documentRef.flatten();
var pngOptions = new PNGSaveOptions();
pngOptions.interlaced = false;
documentRef.saveAs(
  new File(outputDir.fsName + '/character_stage3_side_hair_mask.png'),
  pngOptions,
  true,
  Extension.LOWERCASE
);
documentRef.close(SaveOptions.DONOTSAVECHANGES);
