#target photoshop
app.displayDialogs = DialogModes.NO;

var inputFile = new File('E:/ComfyUI/input/desktop_agent_photoshop_runner/character_side_true_cutout_calibration_input.png');
var outputDir = new Folder('E:/ComfyUI/output/DesktopAgent/Photoshop');
if (!outputDir.exists) outputDir.create();
if (!inputFile.exists) throw new Error('Allowlisted side calibration input is missing.');

function selectSubject() {
  var descriptor = new ActionDescriptor();
  descriptor.putBoolean(stringIDToTypeID('sampleAllLayers'), false);
  executeAction(stringIDToTypeID('autoCutout'), descriptor, DialogModes.NO);
}

var documentRef = app.open(inputFile);
if (documentRef.width.as('px') !== 768 || documentRef.height.as('px') !== 1280) {
  documentRef.close(SaveOptions.DONOTSAVECHANGES);
  throw new Error('Side calibration input must be exactly 768x1280 pixels.');
}
if (documentRef.activeLayer.isBackgroundLayer) documentRef.activeLayer.isBackgroundLayer = false;
documentRef.activeLayer.name = 'Side subject - true transparent calibration';

selectSubject();
documentRef.selection.invert();
documentRef.selection.feather(1);
documentRef.selection.clear();
documentRef.selection.deselect();

var psdOptions = new PhotoshopSaveOptions();
psdOptions.layers = true;
documentRef.saveAs(
  new File(outputDir.fsName + '/character_side_stage3_true_cutout_calibration.psd'),
  psdOptions,
  true,
  Extension.LOWERCASE
);
var pngOptions = new PNGSaveOptions();
pngOptions.interlaced = false;
documentRef.saveAs(
  new File(outputDir.fsName + '/character_side_stage3_true_cutout_calibration.png'),
  pngOptions,
  true,
  Extension.LOWERCASE
);
documentRef.close(SaveOptions.DONOTSAVECHANGES);
