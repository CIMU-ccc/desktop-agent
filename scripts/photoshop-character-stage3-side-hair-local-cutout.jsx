#target photoshop
app.displayDialogs = DialogModes.NO;

var inputFile = new File('E:/ComfyUI/input/desktop_agent_photoshop_runner/character_stage3_side_hair_local_cutout_input.png');
var outputDir = new Folder('E:/ComfyUI/output/DesktopAgent/Photoshop');
if (!outputDir.exists) outputDir.create();
if (!inputFile.exists) throw new Error('Allowlisted side-hair local cutout input is missing.');

function selectSubject() {
  var descriptor = new ActionDescriptor();
  descriptor.putBoolean(stringIDToTypeID('sampleAllLayers'), false);
  executeAction(stringIDToTypeID('autoCutout'), descriptor, DialogModes.NO);
}

var documentRef = app.open(inputFile);
if (documentRef.width.as('px') !== 768 || documentRef.height.as('px') !== 1280) {
  documentRef.close(SaveOptions.DONOTSAVECHANGES);
  throw new Error('Side-hair local cutout input must be exactly 768x1280 pixels.');
}
if (documentRef.activeLayer.isBackgroundLayer) documentRef.activeLayer.isBackgroundLayer = false;
documentRef.activeLayer.name = 'Comfy side candidate - local hair cutout only';

// Clear only pixels Photoshop identifies as background inside the fixed hair
// ROI.  The face/body/wardrobe and every pixel outside this rectangle are
// outside the operation and remain untouched in the working document.
selectSubject();
documentRef.selection.invert();
documentRef.selection.feather(2);
documentRef.selection.select(
  [[244, 64], [440, 64], [440, 254], [244, 254]],
  SelectionType.INTERSECT,
  0,
  false
);
documentRef.selection.clear();
documentRef.selection.deselect();

var psdOptions = new PhotoshopSaveOptions();
psdOptions.layers = true;
documentRef.saveAs(
  new File(outputDir.fsName + '/character_stage3_side_hair_local_cutout.psd'),
  psdOptions,
  true,
  Extension.LOWERCASE
);
var pngOptions = new PNGSaveOptions();
pngOptions.interlaced = false;
documentRef.saveAs(
  new File(outputDir.fsName + '/character_stage3_side_hair_local_cutout.png'),
  pngOptions,
  true,
  Extension.LOWERCASE
);
documentRef.close(SaveOptions.DONOTSAVECHANGES);
