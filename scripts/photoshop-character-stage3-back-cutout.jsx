#target photoshop
app.displayDialogs = DialogModes.NO;

var inputFile = new File('E:/ComfyUI/output/DesktopAgent/character_stage3_back_boot_detail_r9_d058_00001_.png');
var outputDir = new Folder('E:/ComfyUI/output/DesktopAgent/Photoshop');
if (!outputDir.exists) outputDir.create();
var marker = new File(outputDir.fsName + '/character_back_stage3_final.done.txt');

function selectSubject() {
  var descriptor = new ActionDescriptor();
  descriptor.putBoolean(stringIDToTypeID('sampleAllLayers'), false);
  executeAction(stringIDToTypeID('autoCutout'), descriptor, DialogModes.NO);
}

function revealSelectionAsLayerMask() {
  var descriptor = new ActionDescriptor();
  descriptor.putClass(charIDToTypeID('Nw  '), charIDToTypeID('Chnl'));
  var reference = new ActionReference();
  reference.putEnumerated(charIDToTypeID('Chnl'), charIDToTypeID('Chnl'), charIDToTypeID('Msk '));
  descriptor.putReference(charIDToTypeID('At  '), reference);
  descriptor.putEnumerated(charIDToTypeID('Usng'), charIDToTypeID('UsrM'), charIDToTypeID('RvlS'));
  executeAction(charIDToTypeID('Mk  '), descriptor, DialogModes.NO);
}

try {
  if (!inputFile.exists) throw new Error('Back candidate not found: ' + inputFile.fsName);
  var documentRef = app.open(inputFile);
  if (documentRef.activeLayer.isBackgroundLayer) documentRef.activeLayer.isBackgroundLayer = false;
  documentRef.activeLayer.name = 'ComfyUI upscaled boot-detail candidate - Photoshop subject mask only';

  selectSubject();
  revealSelectionAsLayerMask();
  documentRef.selection.deselect();

  var psdOptions = new PhotoshopSaveOptions();
  psdOptions.layers = true;
  documentRef.saveAs(
    new File(outputDir.fsName + '/character_back_stage3_final.psd'),
    psdOptions,
    true,
    Extension.LOWERCASE
  );

  var pngOptions = new PNGSaveOptions();
  pngOptions.interlaced = false;
  documentRef.saveAs(
    new File(outputDir.fsName + '/character_back_stage3_final.png'),
    pngOptions,
    true,
    Extension.LOWERCASE
  );
  documentRef.close(SaveOptions.DONOTSAVECHANGES);

  marker.open('w');
  marker.write('OK: Photoshop Select Subject mask applied to boot-repaired candidate. Existing approved coat tone was preserved; no face pixels were edited.');
  marker.close();
} catch (error) {
  marker.open('w');
  marker.write('ERROR: ' + error.message);
  marker.close();
  throw error;
}
