#target photoshop
app.displayDialogs = DialogModes.NO;

var inputFile = new File('E:/ComfyUI/output/DesktopAgent/Photoshop/character_back_stage3_final.png');
var outputDir = new Folder('E:/ComfyUI/output/DesktopAgent/Photoshop');
if (!outputDir.exists) outputDir.create();
var marker = new File(outputDir.fsName + '/character_back_stage3_boot_ps_r5.done.txt');

function rectangle(left, top, right, bottom) {
  return [[left, top], [right, top], [right, bottom], [left, bottom]];
}

function copyRegionToLayer(documentRef, bounds, name) {
  documentRef.selection.select(rectangle(bounds[0], bounds[1], bounds[2], bounds[3]));
  documentRef.selection.copy(true);
  var layer = documentRef.paste();
  layer.name = name;
  documentRef.selection.deselect();
  return layer;
}

try {
  if (!inputFile.exists) throw new Error('Boot-repair candidate not found: ' + inputFile.fsName);
  var documentRef = app.open(inputFile);
  if (documentRef.activeLayer.isBackgroundLayer) documentRef.activeLayer.isBackgroundLayer = false;
  documentRef.activeLayer.name = 'Approved locked body plus ComfyUI rear boots';

  // Stretch only each existing outsole downward. The top edge is anchored, so
  // ankle height, trouser cuffs, stance and every pixel above the sole stay fixed.
  var leftSole = copyRegionToLayer(documentRef, [190, 837, 263, 852], 'Left boot - thicker continuous rugged outsole');
  leftSole.resize(108, 150, AnchorPosition.TOPCENTER);
  leftSole.adjustBrightnessContrast(-10, 14);

  var rightSole = copyRegionToLayer(documentRef, [294, 837, 367, 852], 'Right boot - thicker continuous rugged outsole');
  rightSole.resize(108, 150, AnchorPosition.TOPCENTER);
  rightSole.adjustBrightnessContrast(-10, 14);

  // Increase local material contrast at the two approved ankle collars. This is
  // a tonal separation only; it does not draw, synthesize or move body anatomy.
  var leftCollar = copyRegionToLayer(documentRef, [197, 786, 263, 800], 'Left ankle collar - material boundary contrast');
  leftCollar.adjustBrightnessContrast(7, 18);
  leftCollar.opacity = 72;

  var rightCollar = copyRegionToLayer(documentRef, [296, 786, 362, 800], 'Right ankle collar - material boundary contrast');
  rightCollar.adjustBrightnessContrast(7, 18);
  rightCollar.opacity = 72;

  var psdOptions = new PhotoshopSaveOptions();
  psdOptions.layers = true;
  documentRef.saveAs(
    new File(outputDir.fsName + '/character_back_stage3_boot_ps_r5.psd'),
    psdOptions,
    true,
    Extension.LOWERCASE
  );

  var pngOptions = new PNGSaveOptions();
  pngOptions.interlaced = false;
  documentRef.saveAs(
    new File(outputDir.fsName + '/character_back_stage3_boot_ps_r5.png'),
    pngOptions,
    true,
    Extension.LOWERCASE
  );
  documentRef.close(SaveOptions.DONOTSAVECHANGES);

  marker.open('w');
  marker.write('OK: Existing rear boot outsoles were stretched downward and ankle-collar contrast was increased. No face, coat, torso, pose, or trouser geometry was edited.');
  marker.close();
} catch (error) {
  marker.open('w');
  marker.write('ERROR: ' + error.message);
  marker.close();
  throw error;
}
