#target photoshop
app.displayDialogs = DialogModes.NO;

var inputFile = new File('E:/ComfyUI/input/desktop_agent_photoshop_runner/character_stage3_back_boot_v10_input.png');
var outputDir = new Folder('E:/ComfyUI/output/DesktopAgent/Photoshop');
if (!outputDir.exists) outputDir.create();

function rgb(red, green, blue) {
  var color = new SolidColor();
  color.rgb.red = red;
  color.rgb.green = green;
  color.rgb.blue = blue;
  return color;
}

function fillPolygon(documentRef, points, color, name, opacity) {
  var layer = documentRef.artLayers.add();
  layer.name = name;
  documentRef.activeLayer = layer;
  documentRef.selection.select(points);
  documentRef.selection.fill(color, ColorBlendMode.NORMAL, 100, false);
  documentRef.selection.deselect();
  layer.opacity = opacity;
  return layer;
}

function rectangle(left, top, right, bottom) {
  return [[left, top], [right, top], [right, bottom], [left, bottom]];
}

function addTread(documentRef, left, right, yTop, yBottom, prefix) {
  var segmentWidth = 8;
  var gap = 5;
  var index = 0;
  for (var x = left; x + segmentWidth <= right; x += segmentWidth + gap) {
    fillPolygon(
      documentRef,
      rectangle(x, yTop, x + segmentWidth, yBottom),
      rgb(7, 8, 10),
      prefix + ' lug ' + index,
      88
    );
    index += 1;
  }
}

if (!inputFile.exists) throw new Error('Allowlisted back-boot geometry input is missing.');
var documentRef = app.open(inputFile);
if (documentRef.width.as('px') !== 512 || documentRef.height.as('px') !== 896) {
  documentRef.close(SaveOptions.DONOTSAVECHANGES);
  throw new Error('Back-boot geometry job requires an exact 512x896 canvas.');
}
if (documentRef.activeLayer.isBackgroundLayer) documentRef.activeLayer.isBackgroundLayer = false;
documentRef.activeLayer.name = 'ComfyUI strict-rear boot base - locked body';

// These two polygons overlap the existing rear heel bottoms and extend only
// downward/outward.  They establish the missing continuous 4 cm outsole slab
// without changing pose, trouser cuffs, boot shafts or any pixel above y=836.
fillPolygon(
  documentRef,
  [[191, 836], [258, 836], [265, 842], [263, 858], [196, 858], [188, 850]],
  rgb(18, 20, 23),
  'Left boot - continuous thick outsole geometry',
  98
);
fillPolygon(
  documentRef,
  [[299, 836], [366, 836], [373, 850], [365, 858], [298, 858], [294, 842]],
  rgb(18, 20, 23),
  'Right boot - continuous thick outsole geometry',
  98
);

// A slightly lighter top rim makes the outsole a readable layer instead of a
// black blob.  ComfyUI will later photorealistically refine these guide tones.
fillPolygon(
  documentRef,
  [[191, 836], [258, 836], [264, 841], [262, 845], [193, 845], [188, 842]],
  rgb(42, 45, 50),
  'Left boot - outsole upper rim',
  82
);
fillPolygon(
  documentRef,
  [[299, 836], [366, 836], [372, 842], [367, 845], [298, 845], [294, 841]],
  rgb(42, 45, 50),
  'Right boot - outsole upper rim',
  82
);

addTread(documentRef, 194, 260, 853, 859, 'Left outsole');
addTread(documentRef, 300, 367, 853, 859, 'Right outsole');

// Rear construction seams communicate the correct camera direction and give
// Canny a clean heel-counter centerline.  No front lace or tongue is drawn.
fillPolygon(documentRef, rectangle(227, 802, 229, 837), rgb(48, 50, 54), 'Left rear heel seam', 38);
fillPolygon(documentRef, rectangle(331, 802, 333, 837), rgb(48, 50, 54), 'Right rear heel seam', 38);

var psdOptions = new PhotoshopSaveOptions();
psdOptions.layers = true;
documentRef.saveAs(
  new File(outputDir.fsName + '/character_back_stage3_boot_v10_geometry.psd'),
  psdOptions,
  true,
  Extension.LOWERCASE
);
var pngOptions = new PNGSaveOptions();
pngOptions.interlaced = false;
documentRef.saveAs(
  new File(outputDir.fsName + '/character_back_stage3_boot_v10_geometry.png'),
  pngOptions,
  true,
  Extension.LOWERCASE
);
documentRef.close(SaveOptions.DONOTSAVECHANGES);
