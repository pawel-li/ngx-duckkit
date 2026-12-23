import { NgComponentOutlet } from '@angular/common';
import {
  Component,
  Type,
  ViewEncapsulation,
  input,
} from '@angular/core';

/** Loads Tailwind CSS while an example on the page needs it. */
@Component({
  selector: 'app-tailwind',
  imports: [NgComponentOutlet],
  template: `<ng-container [ngComponentOutlet]="component()" />`,
  styleUrl: './tailwind.css',
  encapsulation: ViewEncapsulation.None,
  host: { class: 'tailwind', style: 'display: block' },
})
export class Tailwind {
  readonly component = input.required<Type<unknown>>();
}
