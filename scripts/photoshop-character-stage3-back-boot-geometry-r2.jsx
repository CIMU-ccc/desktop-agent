#target photoshop
app.displayDialogs = DialogModes.NO;

var inputFile = new File('E:/ComfyUI/output/DesktopAgent/Photoshop/character_back_stage3_final.png');
var outputDir = new Folder('E:/ComfyUI/output/DesktopAgent/Photoshop');
if (!outputDir.exists) outputDir.create();
var marker = new File(outputDir.fsName + '/character_back_stage3_boot_ps_r6.done.txt');

function rectangle(left, top, right, bottom) {
  return [[left, top], [right, top], [right, bottom], [left, bottom]];
}

function selectDarkPixels(documentRef, bounds) {
  var descriptor = new ActionDescriptor();
  descriptor.putInteger(charIDToTypeID('Fzns'), 24);
  var minimum = new ActionDescriptor();
  minimum.putDouble(charIDToTypeID('Rd  '), 0);
  minimum.putDouble(charIDToTypeID('Grn '), 0);
  minimum.putDouble(charIDToTypeID('Bl  '), 0);
  descriptor.putObject(charIDToTypeID('Mnm '), charIDToTypeID('RGBC'), minimum);
  var maximum = new ActionDescriptor();
  maximum.putDouble(charIDToTypeID('Rd  '), 52);
  maximum.putDouble(charIDToTypeID('Grn '), 52);
  maximum.putDouble(charIDToTypeID('Bl  '), 56);
  descriptor.putObject(charIDToTypeID('Mxm '), charIDToTypeID('RGBC'), maximum);
  descriptor.putInteger(stringIDToTypeID('colorModel'), 0);
  executeAction(charIDToTypeID('ClrR'), descriptor, DialogModes.NO);
  documentRef.selection.select(
    rectangle(bounds[0], bounds[1], bounds[2], bounds[3]),
    SelectionType.INTERSECT,
    0,
    false
  );
}

function copyDarkRegion(documentRef, bounds, name) {
  selectDarkPixels(documentRef, bounds);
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
  documentRef.activeLayer.name = 'Locked stage-3 back candidate';

  // Color-range selection excludes the gray studio pixels inside Photoshop's
  // subject mask, so only genuine dark outsole pixels can be transformed.
  var leftSole = copyDarkRegion(documentRef, [188, 835, 266, 853], 'Left outsole dark-pixel geometry');
  leftSole.resize(108, 145, AnchorPosition.TOPCENTER);
  leftSole.adjustBrightnessContrast(-8, 12);

  var rightSole = copyDarkRegion(documentRef, [291, 835, 369, 853], 'Right outsole dark-pixel geometry');
  rightSole.resize(108, 145, AnchorPosition.TOPCENTER);
  rightSole.adjustBrightnessContrast(-8, 12);

  var leftCollar = copyDarkRegion(documentRef, [195, 783, 266, 802], 'Left ankle collar material boundary');
  leftCollar.adjustBrightnessContrast(10, 20);
  leftCollar.opacity = 68;

  var rightCollar = copyDarkRegion(documentRef, [293, 783, 365, 802], 'Right ankle collar material boundary');
  rightCollar.adjustBrightnessContrast(10, 20);
  rightCollar.opacity = 68;

  var psdOptions = new PhotoshopSaveOptions();
  psdOptions.layers = true;
  documentRef.saveAs(
    new File(outputDir.fsName + '/character_back_stage3_boot_ps_r6.psd'),
    psdOptions,
    true,
    Extension.LOWERCASE
  );
  var pngOptions = new PNGSaveOptions();
  pngOptions.interlaced = false;
  documentRef.saveAs(
    new File(outputDir.fsName + '/character_back_stage3_boot_ps_r6.png'),
    pngOptions,
    true,
    Extension.LOWERCASE
  );
  documentRef.close(SaveOptions.DONOTSAVECHANGES);

  marker.open('w');
  marker.write('OK: Dark-pixel-isolated outsole geometry and ankle-collar contrast applied. No face, coat, torso, pose, or trouser geometry was edited.');
  marker.close();
} catch (error) {
  marker.open('w');
  marker.write('ERROR: ' + error.message);
  marker.close();
  throw error;
}
