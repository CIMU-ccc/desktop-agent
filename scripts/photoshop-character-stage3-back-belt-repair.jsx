#target photoshop
app.displayDialogs = DialogModes.NO;

var inputFile = new File('E:/ComfyUI/input/character_stage3_back_r4c1_base.png');
var outputDir = new Folder('E:/ComfyUI/output/DesktopAgent/Photoshop');
if (!outputDir.exists) outputDir.create();

function contentAwareFill() {
  var fillAction = charIDToTypeID('Fl  ');
  var descriptor = new ActionDescriptor();
  descriptor.putEnumerated(
    charIDToTypeID('Usng'),
    charIDToTypeID('FlCn'),
    stringIDToTypeID('contentAware')
  );
  descriptor.putUnitDouble(charIDToTypeID('Opct'), charIDToTypeID('#Prc'), 100);
  descriptor.putEnumerated(
    charIDToTypeID('Md  '),
    charIDToTypeID('BlnM'),
    charIDToTypeID('Nrml')
  );
  executeAction(fillAction, descriptor, DialogModes.NO);
}

var documentRef = app.open(inputFile);
if (documentRef.activeLayer.isBackgroundLayer) documentRef.activeLayer.isBackgroundLayer = false;
var repairLayer = documentRef.activeLayer.duplicate();
repairLayer.name = 'Comfy back coat belt removal - Photoshop content aware';
documentRef.activeLayer = repairLayer;

documentRef.selection.select([
  [145, 320],
  [368, 320],
  [368, 392],
  [145, 392]
]);
documentRef.selection.feather(8);
contentAwareFill();
documentRef.selection.deselect();

var psdOptions = new PhotoshopSaveOptions();
psdOptions.layers = true;
documentRef.saveAs(
  new File(outputDir.fsName + '/character_back_stage3_belt_repair_v1.psd'),
  psdOptions,
  true,
  Extension.LOWERCASE
);
var pngOptions = new PNGSaveOptions();
pngOptions.interlaced = false;
documentRef.saveAs(
  new File(outputDir.fsName + '/character_back_stage3_belt_repair_v1.png'),
  pngOptions,
  true,
  Extension.LOWERCASE
);
documentRef.close(SaveOptions.DONOTSAVECHANGES);

var marker = new File(outputDir.fsName + '/character_back_stage3_belt_repair_v1.done.txt');
marker.open('w');
marker.write('Photoshop content-aware belt repair completed. Face pixels were not selected or edited.');
marker.close();
