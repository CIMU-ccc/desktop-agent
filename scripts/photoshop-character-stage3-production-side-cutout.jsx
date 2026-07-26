#target photoshop
app.displayDialogs = DialogModes.NO;

var inputFile = new File('E:/ComfyUI/input/desktop_agent_photoshop_runner/character_stage3_side_production_input.png');
var outputDir = new Folder('E:/ComfyUI/output/DesktopAgent/Photoshop');
if (!outputDir.exists) outputDir.create();

function selectSubject() {
  var descriptor = new ActionDescriptor();
  descriptor.putBoolean(stringIDToTypeID('sampleAllLayers'), false);
  executeAction(stringIDToTypeID('autoCutout'), descriptor, DialogModes.NO);
}

function revealSelectionAsLayerMask() {
  var descriptor = new ActionDescriptor();
  var reference = new ActionReference();
  descriptor.putClass(charIDToTypeID('Nw  '), charIDToTypeID('Chnl'));
  reference.putEnumerated(charIDToTypeID('Chnl'), charIDToTypeID('Chnl'), charIDToTypeID('Msk '));
  descriptor.putReference(charIDToTypeID('At  '), reference);
  descriptor.putEnumerated(charIDToTypeID('Usng'), charIDToTypeID('UsrM'), charIDToTypeID('RvlS'));
  executeAction(charIDToTypeID('Mk  '), descriptor, DialogModes.NO);
}

if (!inputFile.exists) throw new Error('Allowlisted side staging input is missing.');
var documentRef = app.open(inputFile);
if (documentRef.activeLayer.isBackgroundLayer) documentRef.activeLayer.isBackgroundLayer = false;
documentRef.activeLayer.name = 'Character side - subject mask only';
selectSubject();
revealSelectionAsLayerMask();
documentRef.selection.deselect();

var psdOptions = new PhotoshopSaveOptions();
psdOptions.layers = true;
documentRef.saveAs(new File(outputDir.fsName + '/character_stage3_side_production.psd'), psdOptions, true, Extension.LOWERCASE);
var pngOptions = new PNGSaveOptions();
pngOptions.interlaced = false;
documentRef.saveAs(new File(outputDir.fsName + '/character_stage3_side_production.png'), pngOptions, true, Extension.LOWERCASE);
documentRef.close(SaveOptions.DONOTSAVECHANGES);
